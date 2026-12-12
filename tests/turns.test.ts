/**
 * client 侧轮次折叠与合并的行为测试。
 * buildTurns 管「当前加载窗口里有什么」，mergeTurns 管「全量大纲与实时
 * 快照谁压谁」——轨道能不能点对，全看 seq 对齐有没有守住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTurns, mergeTurns } from '../src/client/turns.ts'
import type { RailTurn } from '../src/client/turns.ts'

interface NodeSpec {
  kind: string
  data: unknown
  visibility?: 'visible' | 'hidden'
}

function chat(entries: Array<[string, NodeSpec]>): { order: string[]; nodes: Map<string, NodeSpec & { key: string }> } {
  const nodes = new Map(entries.map(([key, n]) => [key, { key, ...n }]))
  return { order: entries.map(([key]) => key), nodes }
}

function userNode(seq: number, text: string): NodeSpec {
  return { kind: 'user', data: { seq, content: [{ type: 'text', text }] } }
}

function assistantNode(text: string): NodeSpec {
  return { kind: 'assistant-step', data: { blocks: [{ kind: 'text', text }] } }
}

test('一根杠 = 一轮：用户消息开轮，后续 assistant-step 并入', () => {
  const turns = buildTurns(chat([
    ['u1', userNode(10, '问题一')],
    ['a1', assistantNode('回答一')],
    ['a2', assistantNode('回答一续')],
    ['u2', userNode(20, '问题二')],
    ['a3', assistantNode('回答二')],
  ]))
  assert.equal(turns.length, 2)
  assert.equal(turns[0].seq, 10)
  assert.equal(turns[0].key, 'u1')
  assert.equal(turns[0].answer, '回答一\n回答一续')
  assert.equal(turns[1].seq, 20)
})

test('hidden 节点不进轨道', () => {
  const turns = buildTurns(chat([
    ['u1', userNode(10, '问题')],
    ['x', { kind: 'user', data: { seq: 11, content: [{ type: 'text', text: '被压缩隐藏的' }] }, visibility: 'hidden' }],
    ['a1', assistantNode('回答')],
  ]))
  assert.equal(turns.length, 1)
  assert.equal(turns[0].seq, 10)
})

test('窗口截断时孤儿回答进占位轮次（seq = -1）', () => {
  const turns = buildTurns(chat([
    ['a0', assistantNode('上半截回答')],
    ['u1', userNode(10, '问题')],
    ['a1', assistantNode('回答')],
  ]))
  assert.equal(turns.length, 2)
  assert.equal(turns[0].seq, -1)
  assert.equal(turns[0].question, '')
  assert.equal(turns[0].answer, '上半截回答')
})

test('tool-call / reasoning / 非 text 块不进预览', () => {
  const turns = buildTurns(chat([
    ['u1', userNode(10, '问题')],
    ['a1', { kind: 'assistant-step', data: { blocks: [
      { kind: 'reasoning', text: '思考链' },
      { kind: 'tool-call', text: '{"cmd": "ls"}' },
      { kind: 'text', text: '只有这句算' },
    ] } }],
    ['t1', { kind: 'tool-result', data: {} }],
  ]))
  assert.equal(turns.length, 1)
  assert.equal(turns[0].answer, '只有这句算')
})

test('回答里的围栏代码块不进预览', () => {
  const turns = buildTurns(chat([
    ['u1', userNode(10, '问题')],
    ['a1', assistantNode('前文\n```diff\n- a\n+ b\n```\n后文')],
  ]))
  assert.equal(turns[0].answer, '前文\n后文')
})

test('用户消息缺 seq 时按占位处理', () => {
  const turns = buildTurns(chat([
    ['u1', { kind: 'user', data: { content: [{ type: 'text', text: '没编号的' }] } }],
    ['a1', assistantNode('回答')],
  ]))
  assert.equal(turns[0].seq, -1)
})

test('空快照返回空数组', () => {
  assert.deepEqual(buildTurns(undefined), [])
})

// ── mergeTurns ──

function outlineTurn(seq: number, question: string): RailTurn {
  return { seq, key: null, question, answer: '大纲里的回答', weight: 10 }
}

function liveTurn(seq: number, key: string, question: string): RailTurn {
  return { seq, key, question, answer: '实时回答', weight: 20 }
}

test('大纲是骨架：未加载的轮次补齐，已加载的按 seq 被实时覆盖', () => {
  const merged = mergeTurns(
    [outlineTurn(1, '第一轮'), outlineTurn(2, '第二轮'), outlineTurn(3, '第三轮')],
    [liveTurn(2, 'u2', '第二轮')],
  )
  assert.deepEqual(merged.map((t) => t.seq), [1, 2, 3])
  assert.equal(merged[0].key, null)
  assert.equal(merged[1].key, 'u2')
  assert.equal(merged[1].answer, '实时回答')
  assert.equal(merged[2].key, null)
})

test('实时快照里正在流式输出的新轮次排进序列', () => {
  const merged = mergeTurns(
    [outlineTurn(1, '第一轮')],
    [liveTurn(1, 'u1', '第一轮'), liveTurn(2, 'u2', '新提问')],
  )
  assert.deepEqual(merged.map((t) => t.seq), [1, 2])
  assert.equal(merged[1].key, 'u2')
})

test('有大纲时占位轮次（seq -1）被丢弃', () => {
  const orphan: RailTurn = { seq: -1, key: 'a0', question: '', answer: '上半截', weight: 5 }
  const merged = mergeTurns([outlineTurn(1, '第一轮')], [orphan, liveTurn(1, 'u1', '第一轮')])
  assert.deepEqual(merged.map((t) => t.seq), [1])
})

test('大纲为空（接口失败）时原样用实时快照，占位轮次保留', () => {
  const orphan: RailTurn = { seq: -1, key: 'a0', question: '', answer: '上半截', weight: 5 }
  const merged = mergeTurns([], [orphan, liveTurn(1, 'u1', '第一轮')])
  assert.deepEqual(merged.map((t) => t.seq), [-1, 1])
})

test('合并结果按 seq 升序', () => {
  const merged = mergeTurns(
    [outlineTurn(3, 'c'), outlineTurn(1, 'a')],
    [liveTurn(2, 'u2', 'b')],
  )
  assert.deepEqual(merged.map((t) => t.seq), [1, 2, 3])
})
