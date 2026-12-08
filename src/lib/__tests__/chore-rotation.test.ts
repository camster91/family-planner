// Take turns (O-39): who gets the next copy of a rotating series.
//
// The pure rule: wrap-around, skipping members who left, idempotent planning.
// Series generation itself is the D1 expansion
// (src/lib/cloudflare/recurring-chores.ts).


import {
  isRotating,
  nextRotationMember,
  nextRotationTurn,
  planRotationTurns,
  sameRotation,
} from '@/lib/chore-rotation'

const S = 'parent-a'
const A = 'teen-a'
const J = 'child-a'

describe('nextRotationTurn / planRotationTurns', () => {
  it('starts with the first person and wraps around', () => {
    expect(planRotationTurns([S, A, J], null, 5).map((t) => t.assignee)).toEqual([S, A, J, S, A])
    expect(planRotationTurns([S, A, J], null, 5).map((t) => t.index)).toEqual([0, 1, 2, 0, 1])
  })

  it('carries on after the previous place', () => {
    expect(nextRotationTurn([S, A, J], 0)).toEqual({ index: 1, assignee: A })
    expect(nextRotationTurn([S, A, J], 2)).toEqual({ index: 0, assignee: S })
  })

  it('a place past the end of a shorter list still wraps', () => {
    expect(nextRotationTurn([S, A], 5)).toEqual({ index: 0, assignee: S })
  })

  it('skips a member who is no longer in the household', () => {
    const active = (id: string) => id !== A
    expect(nextRotationTurn([S, A, J], 0, active)).toEqual({ index: 2, assignee: J })
    expect(planRotationTurns([S, A, J], null, 4, active).map((t) => t.assignee)).toEqual([S, J, S, J])
  })

  it('nobody left: no assignee, the caller falls back', () => {
    expect(nextRotationTurn([S, A], 0, () => false)).toEqual({ index: 1, assignee: null })
  })

  it('an empty list is not a rotation', () => {
    expect(nextRotationTurn([], null)).toBeNull()
    expect(planRotationTurns([], null, 3)).toEqual([])
  })

  it('is deterministic: the same state plans the same people', () => {
    expect(planRotationTurns([S, A, J], 1, 6)).toEqual(planRotationTurns([S, A, J], 1, 6))
  })
})

describe('helpers', () => {
  it('sameRotation compares order', () => {
    expect(sameRotation([S, A], [S, A])).toBe(true)
    expect(sameRotation([S, A], [A, S])).toBe(false)
    expect(sameRotation(null, [])).toBe(true)
  })

  it('isRotating needs two people', () => {
    expect(isRotating([S])).toBe(false)
    expect(isRotating([S, A])).toBe(true)
    expect(isRotating(null)).toBe(false)
  })

  it('nextRotationMember names who is after a place', () => {
    expect(nextRotationMember([S, A, J], 2)).toBe(S)
    expect(nextRotationMember([S, A, J], null)).toBeNull()
    expect(nextRotationMember([S], 0)).toBeNull()
  })
})
