import { expect, test } from 'vitest'
import { screenChanges, usefulComment } from './commentary'

const pixels = (value: number) => new Uint8ClampedArray(160 * 90 * 4).fill(value)
test('send once, ignore cursor and transient frames, coalesce to the latest stable view', () => {
  const send = screenChanges()
  expect(send(pixels(0), 0)).toBe(true)
  expect(send(pixels(255), 1000)).toBe(false)
  const cursor = pixels(0)
  cursor.fill(255, 0, 200)
  expect(send(cursor, 12000)).toBe(false)
  expect(send(pixels(120), 13000)).toBe(false)
  expect(send(pixels(0), 14000)).toBe(false)
  expect(send(pixels(240), 15000)).toBe(false)
  expect(send(pixels(80), 16000)).toBe(false)
  expect(send(pixels(80), 17000)).toBe(true)
  expect(send(pixels(80), 50000)).toBe(false)
})
test('a moving demonstration eventually gets a caption with no backlog', () => {
  const send = screenChanges()
  expect(send(pixels(0), 0)).toBe(true)
  for (let n = 1; n <= 5; n++) expect(send(pixels(40 * n), 12000 + n * 1000)).toBe(n === 5)
})
test('ignore empty, repeated or skipped comments', () => {
  for (const text of ['', 'SKIP', '**SKIP**', ' Відкрито   код! '])
    expect(usefulComment(text, ['Відкрито код.'])).toBe(false)
  expect(usefulComment('Відкрито журнал.', [])).toBe(true)
})
