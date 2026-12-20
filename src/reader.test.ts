import { test, expect } from 'vitest'
import { nextFragment } from './reader'

test('speech waits for a phrase or the last delta', () => {
  expect(nextFragment('Перший закон', false)).toBe(0)
  expect(nextFragment('Це 3.14. Далі', false)).toBe('Це 3.14.'.length)
  expect(nextFragment('Привіт!', true)).toBe(7)
  const words = 'слово '.repeat(80)
  const take = nextFragment(words, false)
  expect(take).toBeGreaterThan(100)
  expect(take).toBeLessThanOrEqual(164)
  expect(words[take]).toBe(' ')
})

test('keep list numbers and path segments with the spoken sentence', () => {
  const sentence = '1. Відкрийте файл deploy/archive.py.'
  expect(nextFragment(sentence + ' Далі', false)).toBe(sentence.length)
  expect(nextFragment('1. Відкрийте файл', false)).toBe(0)
})
