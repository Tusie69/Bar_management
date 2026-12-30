import { describe, expect, it } from 'vitest'

import { rotateZones, weekStartOf, weeksBetween } from '../src/modules/service-teams/zone-rotation.js'

const cycle = ['A', 'B', 'C', 'BAR']

describe('xoay khu theo tuần', () => {
  it('nhóm 1 ở A: sau 1 tuần sang B, sau 3 tuần sang BAR, sau 4 tuần về A', () => {
    const teams = { A: 1, B: 2, C: 3, BAR: 4 }
    expect(rotateZones(cycle, teams, 1).B).toBe(1)
    expect(rotateZones(cycle, teams, 3).BAR).toBe(1)
    expect(rotateZones(cycle, teams, 4)).toEqual(teams)
  })

  it('cả bốn nhóm cùng dịch một khu', () => {
    expect(rotateZones(cycle, { A: 1, B: 2, C: 3, BAR: 4 }, 1)).toEqual({ A: 4, B: 1, C: 2, BAR: 3 })
  })

  it('khu trống dịch theo, kể cả khu chưa khai trong lịch gốc', () => {
    expect(rotateZones(cycle, { A: 1, B: null, C: 3 }, 1)).toEqual({ A: null, B: 1, C: null, BAR: 3 })
  })

  it('không đổi lịch gốc và chịu được chu kỳ rỗng', () => {
    const teams = { A: 1, B: 2, C: 3, BAR: 4 }
    rotateZones(cycle, teams, 2)
    expect(teams).toEqual({ A: 1, B: 2, C: 3, BAR: 4 })
    expect(rotateZones([], {}, 3)).toEqual({})
  })
})

describe('tuần của ngày kinh doanh', () => {
  it('Chủ nhật vẫn thuộc tuần cũ, thứ Hai mở tuần mới', () => {
    expect(weekStartOf('2027-01-03')).toBe('2026-12-28')
    expect(weekStartOf('2027-01-04')).toBe('2027-01-04')
  })

  it('đếm số tuần giữa hai thứ Hai', () => {
    expect(weeksBetween('2026-12-28', '2027-01-04')).toBe(1)
    expect(weeksBetween('2026-12-28', '2027-01-25')).toBe(4)
  })
})
