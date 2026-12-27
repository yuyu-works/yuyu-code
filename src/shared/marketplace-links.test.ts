import { describe, expect, it } from 'vitest'
import { ACCOUNT_URL, URL_SCHEME } from './yuyu/brand'
import {
  marketplaceAddress,
  marketplaceAppLink,
  marketplaceShareUrl,
  marketplaceWebPage,
  parseMarketplaceLink,
} from './marketplace-links'

const GOOD = [
  '@alex/weekly-report',
  '@a/b',
  `@${'a'.repeat(32)}/${'b'.repeat(32)}`,
  's/8hQ2mK7xLpRt',
]

const BAD = [
  '',
  '@alex',
  '@alex/',
  'alex/weekly-report',
  '@-alex/report',
  '@alex/report-',
  '@alex/weekly_report',
  `@${'a'.repeat(33)}/report`,
  `@alex/${'b'.repeat(33)}`,
  '@alex/weekly-report/',
  '@alex/weekly-report/1.2.0',
  '@alex/weekly-report/install',
  '@alex/weekly-report?install=1',
  '@alex/weekly-report?version=1.0.0',
  '@alex/weekly-report?',
  '@alex/weekly-report#install',
  '@alex%2Fweekly-report',
  '@alex/weekly%2Freport',
  '@alex/..',
  '@alex/../me',
  '@alex//weekly-report',
  '@alex\\weekly-report',
  ' @alex/weekly-report',
  '@alex/weekly-report ',
  '@alex/weekly-report\n',
  '@\u0430lex/weekly-report',
  's/',
  's/short',
  `s/${'a'.repeat(33)}`,
  's/8hQ2mK7xLpRt/x',
  's/8hQ2mK7x-pRt',
  'S/8hQ2mK7xLpRt',
]

describe('the address of a shared listing', () => {
  it('has two forms and no other', () => {
    for (const address of GOOD) {
      expect(marketplaceAddress(address), address).toBe(address)
      expect(parseMarketplaceLink(`kettu://marketplace/${address}`), address).toBe(address)
      expect(parseMarketplaceLink(`${URL_SCHEME}://marketplace/${address}`), address).toBe(address)
      expect(marketplaceAppLink(address), address).toBe(`${URL_SCHEME}://marketplace/${address}`)
      expect(marketplaceShareUrl(marketplaceWebPage(address)), address).toBe(
        `${ACCOUNT_URL}/marketplace/${address}`,
      )
    }
    for (const address of BAD) {
      expect(marketplaceAddress(address), JSON.stringify(address)).toBeNull()
      expect(parseMarketplaceLink(`kettu://marketplace/${address}`), address).toBeNull()
      expect(parseMarketplaceLink(`${URL_SCHEME}://marketplace/${address}`), address).toBeNull()
      expect(marketplaceShareUrl(`${ACCOUNT_URL}/marketplace/${address}`), address).toBeNull()
    }
    for (const value of [null, undefined, 7, {}, ['@alex/weekly-report']]) {
      expect(marketplaceAddress(value)).toBeNull()
    }
  })

  it('decodes public app links once, after splitting the two path segments', () => {
    for (const path of ['%40alex/weekly%2Dreport', '@%41lex/weekly-repor%74']) {
      expect(parseMarketplaceLink(`yuyu://marketplace/${path}`)).toBe('@alex/weekly-report')
    }
    expect(marketplaceAddress('@Alex/weekly-report')).toBeNull()
    expect(parseMarketplaceLink('kettu://marketplace/@Alex/weekly-report')).toBeNull()
    for (const path of [
      '%2540alex/report',
      '@alex/report%',
      '@alex/%FF',
      '@alex/%E2%84%AA',
      '@alex/%2e%2e',
      '@alex/%2e%2e/@other/report',
      '@alex/a%2Fb',
      '@alex/report%00',
      '@alex/report%3Finstall=1',
      '@alex/report?enable=1',
      '@alex/report#install',
    ]) {
      expect(parseMarketplaceLink(`yuyu://marketplace/${path}`), path).toBeNull()
    }
  })

  it('is read only from an app link of the marketplace', () => {
    for (const link of [
      'kettu://market/@alex/weekly-report',
      'kettu://marketplace.evil.com/@alex/weekly-report',
      'kettu://user@marketplace/@alex/weekly-report',
      'kettu://marketplace:80/@alex/weekly-report',
      'kettu:marketplace/@alex/weekly-report',
      'kettu:///marketplace/@alex/weekly-report',
      'https://kettu.sh/marketplace/@alex/weekly-report',
      ' kettu://marketplace/@alex/weekly-report',
    ]) {
      expect(parseMarketplaceLink(link), link).toBeNull()
    }
  })

  it('is shown and copied only for a page of our marketplace host', () => {
    const host = new URL(ACCOUNT_URL).host
    for (const url of [
      null,
      undefined,
      '',
      'https://kettu.sh/marketplace/@alex/weekly-report',
      `http://${host}/marketplace/@alex/weekly-report`,
      `https://www.${host}/marketplace/@alex/weekly-report`,
      `https://${host}.evil.com/marketplace/@alex/weekly-report`,
      `https://${host}@evil.com/marketplace/@alex/weekly-report`,
      `https://${host}/other/@alex/weekly-report`,
      'javascript:alert(1)',
    ]) {
      expect(marketplaceShareUrl(url), String(url)).toBeNull()
    }
  })
})
