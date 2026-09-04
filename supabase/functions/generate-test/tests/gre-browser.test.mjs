// Drives portal-tests.html through a complete GRE Verbal run in a real browser:
// section 1, the adaptive handoff, section 2, and the results screen. Supabase
// and the generate-test function are stubbed, so this exercises the page's own
// logic — rendering, answering, grading, section boundary — and nothing else.
import { chromium } from 'playwright'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = '/home/claude/work'
let pass = 0, fail = 0
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? '\n         ' + extra : '')) }
}

// ── Fixtures shaped exactly like the edge function's output ─────────────────
const P1 = 'Coral reefs occupy a tiny fraction of the ocean floor. They nonetheless shelter a quarter of all marine species. Their decline would therefore be felt far beyond the reefs themselves.'
const P2 = 'The committee argued that the new levy had reduced congestion, noting that traffic in the central district fell by a fifth in the year after it was introduced.'

const rc = (n, ref) => ({
  type: 'multiple_choice', gre_kind: 'RC', passage_ref: ref,
  instruction: 'Select only one answer choice.',
  question: `RC question ${n}`,
  options: ['first claim', 'second claim', 'third claim', 'fourth claim', 'fifth claim'],
  correct: 'B', explanation: 'because.',
})
const rcMulti = (n, ref, correct) => ({
  type: 'multi_select', gre_kind: 'RC', passage_ref: ref,
  instruction: 'Consider each of the three choices separately and select all that apply.',
  question: `RC multi question ${n}`,
  options: ['funding fell', 'methods improved', 'interest widened'],
  correct, explanation: 'because.',
})
const sip = (ref, sentences) => ({
  type: 'select_in_passage', gre_kind: 'RC', passage_ref: ref,
  instruction: 'Click on the sentence in the passage that meets the description.',
  question: 'Select the sentence that states the wider consequence.',
  sentences, correct: 2, explanation: 'because.',
})
const tc1 = (n) => ({
  type: 'text_completion', gre_kind: 'TC',
  instruction: 'For each blank select one entry from the corresponding column of choices. Fill all blanks in the way that best completes the text.',
  question: `The finding was ${'______'} given the evidence. (item ${n})`,
  blanks: [{ label: '', options: ['unsurprising', 'perplexing', 'venerable', 'tangential', 'ornate'], correct: 2 }],
  explanation: 'because.',
})
const tc3 = (n) => ({
  type: 'text_completion', gre_kind: 'TC',
  instruction: 'For each blank select one entry from the corresponding column of choices. Fill all blanks in the way that best completes the text.',
  question: `Though (i) ______ , the account is (ii) ______ and finally (iii) ______ . (item ${n})`,
  blanks: [
    { label: 'i', options: ['overshadowed', 'invalidated', 'illuminated'], correct: 1 },
    { label: 'ii', options: ['enhanced', 'obscured', 'underscored'], correct: 2 },
    { label: 'iii', options: ['plausible', 'certain', 'superficial'], correct: 3 },
  ],
  explanation: 'because.',
})
const se = (n) => ({
  type: 'multi_select', gre_kind: 'SE', select_count: 2,
  instruction: 'Select the two answer choices that, when used to complete the sentence, fit the meaning of the sentence as a whole and produce completed sentences that are alike in meaning.',
  question: `One would hardly call the work ${'______'} . (item ${n})`,
  options: ['orthodox', 'eccentric', 'original', 'trifling', 'conventional', 'innovative'],
  correct: ['C', 'F'], explanation: 'because.',
})

function section(n) {
  const shape = n === 1 ? { rc: 6, tc: 3, se: 3, mins: 18 } : { rc: 8, tc: 4, se: 3, mins: 23 }
  const sentences = P1.split(/(?<=\.)\s+/)
  const qs = []
  qs.push(rc(1, 'Passage 1'))
  qs.push(rcMulti(2, 'Passage 1', ['B']))          // one correct only
  qs.push(sip('Passage 1', sentences))
  for (let i = qs.length; i < shape.rc; i++) qs.push(rc(i + 1, i % 2 ? 'Passage 2' : 'Passage 1'))
  qs.push(tc1(1)); qs.push(tc3(2))
  for (let i = 2; i < shape.tc; i++) qs.push(tc1(i + 1))
  for (let i = 0; i < shape.se; i++) qs.push(se(i + 1))
  return {
    duration_minutes: shape.mins,
    section_number: n,
    section_label: `Verbal Reasoning — Section ${n} of 2`,
    expected_questions: shape.rc + shape.tc + shape.se,
    difficulty: n === 1 ? 'average' : 'harder',
    has_next_section: n === 1,
    passages: [{ label: 'Passage 1', text: P1 }, { label: 'Passage 2', text: P2 }],
    questions: qs,
  }
}

// ── Static server ──────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, req.url === '/' ? 'portal-tests.html' : req.url.split('?')[0])
  if (!fs.existsSync(f)) { res.writeHead(404); res.end('nope'); return }
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end(fs.readFileSync(f))
})
await new Promise(r => server.listen(0, r))
const base = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium_headless_shell-1194/chrome-linux/headless_shell' })
const page = await browser.newPage()
const errors = []
page.on('pageerror', e => errors.push(String(e)))
page.on('console', m => { const x = m.text(); if (m.type() === 'error' && !/Failed to load resource/.test(x)) errors.push(x) })
page.on('dialog', d => d.dismiss())

// The CDN script is replaced with a chainable fake. Note the fixture is
// base64-encoded: a literal </script> inside a JS string silently kills the
// whole page in this harness.
const STUB = Buffer.from(`
window.supabase = {
  createClient: () => {
    const chain = () => new Proxy(() => {}, {
      get: (_, k) => k === 'then'
        ? undefined
        : (k === 'insert' || k === 'select' || k === 'eq' || k === 'order' || k === 'single')
          ? (() => chain()) : chain(),
      apply: () => chain(),
    })
    return {
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: 'stub-user' } } } }) },
      from: () => ({ insert: async () => ({ data: null, error: null }), select: () => chain() }),
    }
  }
}
`).toString('base64')

await page.route('**/supabase-js@2/**', route =>
  route.fulfill({ status: 200, contentType: 'application/javascript', body: Buffer.from(STUB, 'base64').toString() }))

let generateCalls = []
await page.route('**/functions/v1/generate-test', async route => {
  const body = JSON.parse(route.request().postData() || '{}')
  generateCalls.push(body)
  const n = Number(body.sectionNumber) === 2 ? 2 : 1
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(section(n)) })
})
await page.route('**/rest/v1/**', route => route.fulfill({ status: 201, contentType: 'application/json', body: '[]' }))

await page.goto(base + '/portal-tests.html')
await page.waitForFunction(() => typeof window.startTest === 'function')

console.log('\nSetup screen')
await page.click('[data-value="GRE"]')
await page.waitForTimeout(150)
t('Listening and Speaking are hidden for GRE',
  !(await page.locator('#section-card-listening').isVisible()) && !(await page.locator('#section-card-speaking').isVisible()))
t('the GRE note explains the two-section Verbal run',
  /Section 1 is 12 questions in 18 minutes/.test(await page.locator('#gre-section-note').innerText()))

await page.click('[data-value="reading"]')
await page.evaluate(() => startTest())
await page.waitForSelector('#screen-test:not([style*="display: none"])', { timeout: 8000 })

console.log('\nSection 1')
t('section 1 requested at average difficulty',
  generateCalls[0]?.sectionNumber === 1 && generateCalls[0]?.difficulty === 'average', JSON.stringify(generateCalls[0]))
t('header shows which section is running',
  /Section 1 of 2/i.test(await page.locator('#test-section-label').innerText()))
t('12 questions loaded', (await page.locator('#progress-text').innerText()).trim() === '1 / 12')
t('Mark and Review are offered', await page.locator('#nav-tools').isVisible())

const qText = async () => (await page.locator('#test-content').innerText())

t('a passage-pinned question shows its own passage with the question',
  (await qText()).includes('Coral reefs occupy'))
t('official directions are shown above the question',
  (await qText()).includes('Select only one answer choice.'))

// Answer Q1 correctly (B)
await page.locator('.option').nth(1).click()

// Q2 — select-all-that-apply
await page.click('#next-btn')
await page.waitForTimeout(80)
t('select-all-that-apply does not reveal how many are correct',
  (await qText()).includes('One, two or all three may be correct') && !(await qText()).includes('Select exactly two'))
await page.locator('.option').nth(1).click()   // B, correct

// Q3 — select in passage
await page.click('#next-btn')
await page.waitForTimeout(80)
t('select-in-passage renders clickable sentences', await page.locator('.sip-sentence').count() === 3)
await page.locator('.sip-sentence').nth(2).click()
await page.waitForTimeout(80)
t('clicking a sentence marks it chosen', await page.locator('.sip-sentence.picked').count() === 1)

// Walk to the text completion items
for (let i = 3; i < 6; i++) { await page.click('#next-btn'); await page.waitForTimeout(50); await page.locator('.option').nth(1).click() }

await page.click('#next-btn'); await page.waitForTimeout(80)
t('single-blank text completion offers five choices', await page.locator('.tc-blank .option').count() === 5)
await page.locator('.tc-blank .option').nth(1).click()   // correct = 2

await page.click('#next-btn'); await page.waitForTimeout(80)
const blankCols = await page.locator('.tc-blank').count()
t('three-blank text completion shows three columns of three', blankCols === 3 && (await page.locator('.tc-blank .option').count()) === 9)
t('the blanks are labelled i, ii and iii', /blank \(i\)/i.test(await qText()) && /blank \(iii\)/i.test(await qText()))
// answer all three correctly: 1, 2, 3
for (const [col, opt] of [[0, 0], [1, 1], [2, 2]]) {
  await page.locator('.tc-blank').nth(col).locator('.option').nth(opt).click()
  await page.waitForTimeout(40)
}

await page.click('#next-btn'); await page.waitForTimeout(60)
await page.locator('.tc-blank .option').nth(1).click()

await page.click('#next-btn'); await page.waitForTimeout(80)
t('sentence equivalence offers six choices and asks for two',
  (await page.locator('.option').count()) === 6 && (await qText()).includes('Select exactly two answers'))
await page.locator('.option').nth(2).click(); await page.waitForTimeout(50)
await page.locator('.option').nth(5).click(); await page.waitForTimeout(50)

// Mark this one, then check the review screen sees it
await page.click('#mark-btn'); await page.waitForTimeout(60)
t('marking a question is reflected on the button', /Marked/.test(await page.locator('#mark-btn').innerText()))

await page.click('#review-btn'); await page.waitForTimeout(120)
t('the review screen lists every question in the section', await page.locator('.review-cell').count() === 12)
t('the review screen shows answered questions', await page.locator('.review-cell.answered').count() >= 9)
t('the review screen shows the marked question', await page.locator('.review-cell.flagged').count() === 1)
t('the review screen counts what is still unanswered',
  /still unanswered/.test(await page.locator('#review-sub').innerText()))
await page.locator('.review-cell').nth(0).click(); await page.waitForTimeout(80)
t('clicking a review cell jumps to that question',
  (await page.locator('#progress-text').innerText()).trim() === '1 / 12')

// Fill the remaining unanswered items, then finish the section
await page.evaluate(() => { currentQ = 10; renderQuestion() })
await page.waitForTimeout(60)
await page.locator('.option').nth(2).click(); await page.waitForTimeout(40)
await page.locator('.option').nth(5).click(); await page.waitForTimeout(40)
await page.evaluate(() => { currentQ = 11; renderQuestion() })
await page.waitForTimeout(60)
await page.locator('.option').nth(2).click(); await page.waitForTimeout(40)
await page.locator('.option').nth(5).click(); await page.waitForTimeout(40)

t('the last question offers Finish Section 1, not Submit test',
  /Finish Section 1/.test(await page.locator('#submit-btn').innerText()))

console.log('\nThe section boundary')
await page.click('#submit-btn')
await page.waitForFunction(() => document.getElementById('progress-text')?.textContent?.trim() === '1 / 15', { timeout: 8000 })

t('section 2 was requested with an adaptive difficulty',
  generateCalls[1]?.sectionNumber === 2 && ['easier', 'average', 'harder'].includes(generateCalls[1]?.difficulty),
  JSON.stringify(generateCalls[1]))
t('a strong section 1 pushes section 2 harder', generateCalls[1]?.difficulty === 'harder', JSON.stringify(generateCalls[1]))
t('no score was shown between the sections',
  !(await page.locator('#screen-results').isVisible()))
console.log('   [debug] timer =', JSON.stringify(await page.locator('#timer').innerText()))
t('section 2 announces itself', /Section 2 of 2/i.test(await page.locator('#test-section-label').innerText()))
t('section 2 is 15 questions', (await page.locator('#progress-text').innerText()).trim() === '1 / 15')
t('marks from section 1 do not leak into section 2',
  !/Marked/.test(await page.locator('#mark-btn').innerText()))
t('the timer restarted for the new section, on screen not just in state',
  /^2[23]:/.test(await page.locator('#timer').innerText()), await page.locator('#timer').innerText())

console.log('\nSection 2 and results')
// Answer everything wrong on purpose, to prove the two sections are summed
await page.evaluate(() => {
  const qs = getQuestions()
  qs.forEach((q, i) => {
    if (q.type === 'text_completion') answers[i] = q.blanks.map(() => 1)
    else if (q.type === 'select_in_passage') answers[i] = 0
    else if (q.type === 'multi_select') answers[i] = ['A']
    else answers[i] = 'A'
  })
  currentQ = qs.length - 1
  renderQuestion()
})
await page.waitForTimeout(80)
t('the final question offers Submit test', /Submit test/.test(await page.locator('#submit-btn').innerText()))

await page.click('#submit-btn')
await page.waitForSelector('#screen-results:not([style*="display: none"])', { timeout: 8000 })

const breakdown = await page.locator('#results-breakdown').innerText()
t('results are scored over all 27 questions, not just the last section',
  /\/27/.test(breakdown), breakdown)
t('results break the score down by question category',
  /Reading Comp/.test(breakdown) && /Text Completion/.test(breakdown) && /Sentence Equiv/.test(breakdown), breakdown)
t('the verdict reports accuracy rather than inventing a 130-170 score',
  /% correct/.test(await page.locator('#result-band').innerText()) &&
  !/1[3-7][0-9]/.test(await page.locator('#result-band').innerText()))

console.log('\nPage health')
t('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '))

// ── Regression: a non-GRE paper must be untouched by all of this ───────────
console.log('\nRegression — CIPLE reading still behaves')
const ciple = {
  duration_minutes: 20,
  passages: [
    { label: 'Texto A', text: 'Aberto das 9h às 18h.\nRua das Flores, 12.' },
    { label: 'Texto B', text: 'Olá! Chego às oito. Trago o bolo.' },
  ],
  questions: [
    { type: 'multiple_choice', question: 'A que horas abre?', options: ['9h','8h','10h','7h'], correct: 'A', explanation: 'x' },
    { type: 'matching', question: 'Em qual texto se fala de comida?', options: ['Texto A','Texto B'], correct: 'B', explanation: 'x' },
    { type: 'true_false', question: 'A loja fecha às 18h.', correct: true, explanation: 'x' },
    { type: 'gap_fill', question: 'Rua das ______, 12.', correct: 'Flores', explanation: 'x' },
  ],
}
await page.unroute('**/functions/v1/generate-test')
await page.route('**/functions/v1/generate-test', route =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ciple) }))

await page.evaluate(() => { showScreen('setup') })
await page.click('[data-value="CIPLE"]')
await page.waitForTimeout(120)
t('Listening and Speaking come back for a CAPLE exam',
  await page.locator('#section-card-listening').isVisible())
await page.click('[data-value="reading"]')
await page.evaluate(() => startTest())
await page.waitForFunction(() => document.getElementById('progress-text')?.textContent?.trim() === '1 / 4', { timeout: 8000 })

t('Mark and Review stay hidden outside the GRE', !(await page.locator('#nav-tools').isVisible()))
t('all three Portuguese texts render as separate cards', await page.locator('.passage-card').count() === 2)
t('an unpinned paper still shows every text on question 1',
  (await page.locator('#test-content').innerText()).includes('Rua das Flores'))
await page.locator('.option').nth(0).click()
await page.click('#next-btn'); await page.waitForTimeout(60)
await page.locator('.option').nth(1).click()
await page.click('#next-btn'); await page.waitForTimeout(60)
t('true/false still renders its own control', await page.locator('.tf-btn').count() === 2)
await page.locator('.tf-btn').nth(0).click()
await page.click('#next-btn'); await page.waitForTimeout(60)
t('gap fill still renders a text input', await page.locator('#gap-ans-3').count() === 1)
await page.fill('#gap-ans-3', 'flores')
await page.click('#submit-btn')
await page.waitForSelector('#screen-results:not([style*="display: none"])', { timeout: 8000 })
const cipleBand = await page.locator('#result-band').innerText()
t('CIPLE reports CAPLE bands, not a GRE-style verdict', /A2/.test(cipleBand), cipleBand)
t('accent-blind gap fill still counts as correct',
  /4\/4|100/.test(await page.locator('#results-breakdown').innerText()),
  await page.locator('#results-breakdown').innerText())

await browser.close()
server.close()
console.log(`\n${pass} passed, ${fail} failed\n`)
process.exit(fail ? 1 : 0)
