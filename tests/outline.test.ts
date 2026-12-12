/**
 * host 侧大纲折叠的行为测试：事件流 → 轮次目录。
 * 覆盖的都是预览质量的命门：注入上下文不能开轮、代码块不能进预览、
 * 窗口外的孤儿回答不能占位。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildOutline } from '../src/outline.ts'

interface EventSpec {
  type: string
  seq: number
  data?: unknown
}

function queryReturning(events: EventSpec[]): { readSession(id: string): Promise<{ events: EventSpec[] }> } {
  return { readSession: async () => ({ events }) }
}

function userMessage(seq: number, text: string, kind = 'user'): EventSpec {
  return { type: 'user/message', seq, data: { source: { kind }, content: [{ type: 'text', text }] } }
}

function assistantMessage(seq: number, text: string): EventSpec {
  return { type: 'assistant/message', seq, data: { message: { content: [{ type: 'text', text }] } } }
}

test('一轮 = 一条真人提问 + 该轮助手的纯文字', async () => {
  const turns = await buildOutline(queryReturning([
    userMessage(1, '第一个问题'),
    assistantMessage(2, '第一段回答'),
    assistantMessage(3, '第二段回答'),
    userMessage(4, '第二个问题'),
    assistantMessage(5, '另一轮的回答'),
  ]), 's')
  assert.equal(turns.length, 2)
  assert.equal(turns[0].seq, 1)
  assert.equal(turns[0].question, '第一个问题')
  assert.equal(turns[0].answer, '第一段回答\n第二段回答')
  assert.equal(turns[1].question, '第二个问题')
})

test('agent.inject() 塞进来的上下文不开轮', async () => {
  // plugin 注入的上下文与真人提问共用 user/message 类型，只能靠 source.kind 区分
  const turns = await buildOutline(queryReturning([
    userMessage(1, '文件变更通知：foo.ts', 'inject'),
    userMessage(2, '真正的问题', 'user'),
    userMessage(3, 'AGENTS.md 全文', 'inject'),
    assistantMessage(4, '回答'),
  ]), 's')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].seq, 2)
})

test('回答预览剔除围栏代码块，提问压成单行', async () => {
  const turns = await buildOutline(queryReturning([
    userMessage(1, '多行\n\n提问   带空白'),
    assistantMessage(2, '前文\n```bash\nrm -rf /\n```\n后文'),
  ]), 's')
  assert.equal(turns[0].question, '多行 提问 带空白')
  assert.equal(turns[0].answer, '前文\n后文')
  assert.ok(!turns[0].answer.includes('rm -rf'))
})

test('markdown 修饰不进预览', async () => {
  const turns = await buildOutline(queryReturning([
    userMessage(1, 'q'),
    assistantMessage(2, '## 标题\n- [ ] 任务\n> 引用\n**加粗** 和 `代码`'),
  ]), 's')
  assert.equal(turns[0].answer, '标题\n任务\n引用\n加粗 和 代码')
})

test('提问之前的助手输出没有轮次可挂，不进大纲', async () => {
  const turns = await buildOutline(queryReturning([
    assistantMessage(1, '孤儿回答'),
    userMessage(2, '问题'),
    assistantMessage(3, '回答'),
  ]), 's')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].answer, '回答')
})

test('非 text 块（图片、工具调用、思考链）不进预览', async () => {
  const turns = await buildOutline(queryReturning([
    { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [
      { type: 'image', url: 'data:...' },
      { type: 'text', text: '看图' },
      { type: 'reasoning', text: '内心独白' },
    ] } },
    assistantMessage(2, '回答'),
  ]), 's')
  assert.equal(turns[0].question, '看图')
})

test('提问超长截断到 120 并补省略号', async () => {
  const turns = await buildOutline(queryReturning([
    userMessage(1, '长'.repeat(200)),
    assistantMessage(2, '回答'),
  ]), 's')
  assert.equal(turns[0].question.length, 121)
  assert.ok(turns[0].question.endsWith('…'))
  // weight 按未截断的原文体量记
  assert.ok(turns[0].weight >= 200)
})

test('提问与回答都空的轮次不进大纲', async () => {
  const turns = await buildOutline(queryReturning([
    userMessage(1, '   '),
    userMessage(2, '问题'),
    assistantMessage(3, '回答'),
  ]), 's')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].seq, 2)
})

test('空日志返回空数组', async () => {
  assert.deepEqual(await buildOutline(queryReturning([]), 's'), [])
})
