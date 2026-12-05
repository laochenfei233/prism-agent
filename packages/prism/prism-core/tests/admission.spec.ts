import { describe, expect, it } from 'vitest'
import { containsTransientProgress, transientProgressPattern } from '../src/admission.ts'

describe('containsTransientProgress', () => {
  it.each([
    ['the migration is still in progress'],
    ['we are working on the rewrite'],
    ['the next step is to split the module'],
    ['尚未合并'],
    ['这个项目正在进行迁移'],
    ['下一步要拆分模块'],
    ['待验收的功能点'],
    ['TODO: wire the fallback'],
  ])('matches transient wording: %s', (text) => {
    expect(containsTransientProgress(text)).toBe(true)
  })

  it.each([
    ['the default storage backend is sqlite'],
    ['必须先运行 typecheck 再提交'],
    ['本仓库的约定是单行提交信息'],
    [''],
  ])('passes durable claims: %s', (text) => {
    expect(containsTransientProgress(text)).toBe(false)
  })

  it('exports the pattern the memory distiller excludes its convention rule with', () => {
    expect(transientProgressPattern.test('还没跑完')).toBe(true)
    expect(transientProgressPattern.source).toContain('in\\s+progress')
  })
})
