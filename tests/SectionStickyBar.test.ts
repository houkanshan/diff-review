import { describe, expect, it } from 'vitest'
import { pinnedSection, sectionLead } from '../src/client/SectionStickyBar'

describe('pinnedSection', () => {
  it('pins nothing while the first overview is still at the top', () => {
    expect(pinnedSection([])).toBeNull()
    expect(pinnedSection([0, 500])).toBeNull()
  })

  it('pins the last section that scrolled past the top', () => {
    expect(pinnedSection([-40, 500, 900])).toEqual({ index: 0, top: 0 })
    expect(pinnedSection([-900, -40, 500])).toEqual({ index: 1, top: 0 })
  })

  it('lets the next section push the bar out before taking over', () => {
    expect(pinnedSection([-500, 10])).toEqual({ index: 0, top: -18 })
    expect(pinnedSection([-500, 0])).toBeNull()
    expect(pinnedSection([-500, -3])).toEqual({ index: 1, top: 0 })
  })
})

describe('sectionLead', () => {
  it('returns the first text line and keeps inline Markdown', () => {
    expect(sectionLead('\n**Who saves?**\n\nDetails')).toBe('**Who saves?**')
    expect(sectionLead('one\ntwo')).toBe('one')
  })

  it('drops block markers', () => {
    expect(sectionLead('## Entry `a`')).toBe('Entry `a`')
    expect(sectionLead('> - [x] done')).toBe('done')
    expect(sectionLead('---\n1. first')).toBe('first')
    expect(sectionLead('')).toBe('')
  })
})
