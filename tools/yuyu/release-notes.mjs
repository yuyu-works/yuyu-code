// @ts-check
// Checks a release's notes before they are signed into its update files, with the code the app
// shows them by: someone who uses the app in Chinese has to get the Chinese part.
//
//   node tools/yuyu/release-notes.mjs <notes.md>

import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { appCode } from './app-code.mjs'

/** @param {string} notes */
export async function checkNotes(notes) {
  const { selectLocaleMarkdown } = await appCode('src/shared/release-notes-parser.ts')
  const { bilingual, markdown } = selectLocaleMarkdown(notes, 'zh-CN')
  if (!bilingual || !/\p{Script=Han}/u.test(markdown)) {
    throw new Error(
      'the app would show these notes in English to people who use it in Chinese: put the Chinese part between <details><summary>中文</summary> and </details>, with an empty line after the first and before the last',
    )
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('name the file with the notes')
    await checkNotes(readFileSync(process.argv[2], 'utf8'))
    console.log('The app shows these notes in English and in Chinese.')
  } catch (error) {
    console.error(`release-notes: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
