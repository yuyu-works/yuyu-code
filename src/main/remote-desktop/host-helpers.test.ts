import { expect, it } from 'vitest'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { NO_PROGRAM_MESSAGE } from './host-helpers'

it('names this product when screen sharing is unavailable', () => {
  expect(NO_PROGRAM_MESSAGE).toBe(
    `This build of ${PRODUCT_NAME} cannot share this computer’s screen`,
  )
})
