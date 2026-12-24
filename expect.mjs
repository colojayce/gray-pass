import assert from "node:assert/strict"

export function expect(actual) {
  return {
    toBe(expected) {
      assert.equal(actual, expected)
    },
    toEqual(expected) {
      assert.deepEqual(actual, expected)
    },
    toBeGreaterThan(expected) {
      assert.ok(actual > expected, `${actual} is not greater than ${expected}`)
    },
    toBeLessThan(expected) {
      assert.ok(actual < expected, `${actual} is not less than ${expected}`)
    },
    toBeLessThanOrEqual(expected) {
      assert.ok(actual <= expected, `${actual} is not less than or equal to ${expected}`)
    },
    toBeTruthy() {
      assert.ok(actual)
    },
    toBeUndefined() {
      assert.equal(actual, undefined)
    },
    toContain(expected) {
      assert.ok(String(actual).includes(expected), `${actual} does not contain ${expected}`)
    },
    not: {
      toBe(expected) {
        assert.notEqual(actual, expected)
      },
    },
  }
}
