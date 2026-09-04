// Adversarial tests for the GRE additions to generate-test.
// Run: node gre-validator.test.mjs
// The point is not "does it work on good input" — it is that every way a model
// can hand back a subtly broken GRE item is caught before a student meets it.
globalThis.Deno = { serve: () => {}, env: { get: () => 'x' } }
const m = await import('/tmp/gen.mjs')
const { cleanQuestions, resolvePassageLinks, normalise, splitSentences, greVerbalPrompt, greIssuePrompt, GRE_ISSUE_INSTRUCTIONS } = m

let pass = 0, fail = 0
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ok   ' + name) }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + e.message) }
}
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }
const ok = (c, msg) => { if (!c) throw new Error(msg || 'expected truthy') }

const clean = qs => { const p = []; return { out: cleanQuestions(qs, p), problems: p } }

console.log('\nText Completion')

t('single blank with 5 options survives', () => {
  const { out } = clean([{ type: 'text_completion', question: 'The ______ result.', gre_kind: 'TC',
    blanks: [{ label: '', options: ['imperceptibly','permanently','irregularly','precariously','relentlessly'], correct: '3' }], explanation: 'x' }])
  eq(out.length, 1); eq(out[0].blanks[0].correct, 3)
  eq(out[0].gre_kind, 'TC', 'gre_kind must survive the cleaner')
})

t('single blank with only 3 options is rejected', () => {
  const { out, problems } = clean([{ type: 'text_completion', question: 'x ______',
    blanks: [{ options: ['eminence','temperance','notoriety'], correct: '1' }], explanation: '' }])
  eq(out.length, 0); ok(/needs 5/.test(problems[0]), problems[0])
})

t('two blanks with 5 options each is rejected', () => {
  const { out, problems } = clean([{ type: 'text_completion', question: '(i) ______ (ii) ______',
    blanks: [{ options: ['one','two','three','four','five'], correct: '1' }, { options: ['six','seven','eight','nine','ten'], correct: '1' }], explanation: '' }])
  eq(out.length, 0); ok(/needs 3/.test(problems[0]), problems[0])
})

t('three blanks with 3 options each survives', () => {
  const { out } = clean([{ type: 'text_completion', question: '(i)_(ii)_(iii)_',
    blanks: [{ label: 'i', options: ['overshadowed','invalidated','illuminated'], correct: '1' },
             { label: 'ii', options: ['enhance','obscure','underscore'], correct: '2' },
             { label: 'iii', options: ['plausibility','certainty','superficiality'], correct: '3' }], explanation: '' }])
  eq(out.length, 1); eq(out[0].blanks.map(b => b.correct), [1,2,3])
})

t('four blanks is rejected — the real exam allows at most three', () => {
  const { out } = clean([{ type: 'text_completion', question: 'x',
    blanks: Array.from({length:4}, () => ({ options:['alpha','beta','gamma'], correct:'1' })), explanation: '' }])
  eq(out.length, 0)
})

t('answer index out of range is rejected', () => {
  const { out, problems } = clean([{ type: 'text_completion', question: 'x ______',
    blanks: [{ options: ['one','two','three','four','five'], correct: '6' }], explanation: '' }])
  eq(out.length, 0); ok(/outside 1-5/.test(problems[0]), problems[0])
})

t('zero index rejected — the key is 1-based, and 0 would silently read as blank 1', () => {
  const { out } = clean([{ type: 'text_completion', question: 'x', blanks: [{ options:['one','two','three','four','five'], correct:'0' }], explanation: '' }])
  eq(out.length, 0)
})

t('duplicate options within a blank rejected — two identical choices cannot have one key', () => {
  const { out, problems } = clean([{ type: 'text_completion', question: 'x',
    blanks: [{ options: ['same','same','third','fourth','fifth'], correct: '1' }], explanation: '' }])
  eq(out.length, 0); ok(/duplicate/.test(problems[0]), problems[0])
})

t('empty option text rejected', () => {
  const { out } = clean([{ type: 'text_completion', question: 'x',
    blanks: [{ options: ['one','','three','four','five'], correct: '1' }], explanation: '' }])
  eq(out.length, 0)
})

t('blanks made of bare letter labels are rejected', () => {
  const { out, problems } = clean([{ type: 'text_completion', question: 'x ______',
    blanks: [{ options: ['A','B','C','D','E'], correct: '1' }], explanation: '' }])
  eq(out.length, 0); ok(/letter labels/.test(problems[0]), problems[0])
})

t('a blank whose choices merely start with letters is kept', () => {
  const { out } = clean([{ type: 'text_completion', question: 'x ______',
    blanks: [{ options: ['abate','banish','curtail','deepen','enlarge'], correct: '1' }], explanation: '' }])
  eq(out.length, 1, 'real words beginning a,b,c,d,e must not look like labels')
})

console.log('\nSentence Equivalence vs Reading Comp select-all — the shared widget')

t('SE with exactly two answers survives and keeps select_count', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x ______', select_count: 2, gre_kind: 'SE',
    options: ['orthodox','eccentric','original','trifling','conventional','innovative'], correct_multi: ['C','F'], explanation: '' }])
  eq(out.length, 1); eq(out[0].correct, ['C','F']); eq(out[0].select_count, 2)
})

t('SE with only one answer is rejected', () => {
  const { out, problems } = clean([{ type: 'multi_select', question: 'x', select_count: 2,
    options: ['orthodox','eccentric','original','trifling','conventional','innovative'], correct_multi: ['B'], explanation: '' }])
  eq(out.length, 0); ok(/exactly 2/.test(problems[0]), problems[0])
})

t('SE with three answers is rejected', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x', select_count: 2,
    options: ['orthodox','eccentric','original','trifling','conventional','innovative'], correct_multi: ['A','B','C'], explanation: '' }])
  eq(out.length, 0)
})

t('RC select-all with ONE correct answer survives — the old rule deleted these', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x', gre_kind: 'RC',
    options: ['funding fell','methods improved','interest widened'], correct_multi: ['B'], explanation: '' }])
  eq(out.length, 1); eq(out[0].correct, ['B'])
  ok(out[0].select_count === undefined, 'RC multi must NOT claim exactly-two')
})

t('RC select-all with all three correct survives', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x',
    options: ['funding fell','methods improved','interest widened'], correct_multi: ['A','B','C'], explanation: '' }])
  eq(out.length, 1); eq(out[0].correct.length, 3)
})

t('RC select-all with zero correct is rejected', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x', options: ['funding fell','methods improved','interest widened'], correct_multi: [], explanation: '' }])
  eq(out.length, 0)
})

t('answer letter beyond the option list is dropped, not silently kept', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x', options: ['funding fell','methods improved','interest widened'], correct_multi: ['A','F'], explanation: '' }])
  eq(out.length, 1); eq(out[0].correct, ['A'])
})

t('duplicate answer letters collapse rather than faking a two-answer SE', () => {
  const { out } = clean([{ type: 'multi_select', question: 'x', select_count: 2,
    options: ['orthodox','eccentric','original','trifling','conventional','innovative'], correct_multi: ['B','B'], explanation: '' }])
  eq(out.length, 0, 'B,B is one distinct answer and must not pass as two')
})

console.log('\nSelect-in-passage')

const passages = [{ label: 'Passage 1', text: 'Alpha runs first. Beta follows it closely. Gamma ends the account.' }]

t('exact sentence resolves to its index', () => {
  const { out } = clean([{ type: 'select_in_passage', question: 'Select the sentence…',
    passage_ref: 'Passage 1', correct_sentence: 'Beta follows it closely.', explanation: '' }])
  const p = []
  const res = resolvePassageLinks(out, passages, p)
  eq(res.length, 1); eq(res[0].correct, 1)
  eq(res[0].sentences.length, 3)
  ok(res[0].correct_sentence === undefined, 'raw sentence should be replaced by an index')
})

t('sentence not present in any passage is dropped', () => {
  const { out } = clean([{ type: 'select_in_passage', question: 'x',
    passage_ref: 'Passage 1', correct_sentence: 'Delta never appears.', explanation: '' }])
  const p = []
  eq(resolvePassageLinks(out, passages, p).length, 0)
  ok(/not in any passage/.test(p[0]), p[0])
})

t('wrong passage label still resolves by searching the others', () => {
  const { out } = clean([{ type: 'select_in_passage', question: 'x',
    passage_ref: 'Passage 9', correct_sentence: 'Gamma ends the account.', explanation: '' }])
  const p = []
  const res = resolvePassageLinks(out, passages, p)
  eq(res.length, 1); eq(res[0].correct, 2); eq(res[0].passage_ref, 'Passage 1')
})

t('whitespace and curly quotes do not break the match', () => {
  const ps = [{ label: 'P', text: 'He called it a “fine” result. Nothing else happened.' }]
  const { out } = clean([{ type: 'select_in_passage', question: 'x',
    passage_ref: 'P', correct_sentence: 'He called it a "fine"  result.', explanation: '' }])
  eq(resolvePassageLinks(out, ps, []).length, 1)
})

t('empty target sentence is rejected at the cleaner', () => {
  const { out } = clean([{ type: 'select_in_passage', question: 'x', correct_sentence: '   ', explanation: '' }])
  eq(out.length, 0)
})

t('a dangling passage_ref on a normal question loses the pin but keeps the question', () => {
  const { out } = clean([{ type: 'multiple_choice', question: 'x', passage_ref: 'Passage 7',
    options: ['first','second','third','fourth','fifth'], correct: 'A', explanation: '' }])
  const p = []
  const res = resolvePassageLinks(out, passages, p)
  eq(res.length, 1)
  ok(res[0].passage_ref === undefined, 'bad ref should be removed')
  ok(/unknown passage/.test(p[0]), p[0])
})

console.log('\nSentence splitting')

t('splits on terminal punctuation followed by a capital', () => {
  eq(splitSentences('One thing. Two things! Three?').length, 3)
})

t('does not split a decimal or an abbreviation mid-sentence', () => {
  eq(splitSentences('Growth reached 3.5 percent that year.').length, 1)
})

t('keeps a quoted sentence whole', () => {
  eq(splitSentences('She wrote "it is done." The matter closed.').length, 2)
})

console.log('\nRegression: the older exams must be untouched')

t('a plain Portuguese multiple choice still passes', () => {
  const { out } = clean([{ type: 'multiple_choice', question: 'Qual?', options: ['à','a','e','o'], correct: 'B', explanation: 'x' }])
  eq(out.length, 1)
})

t('letters-as-options is still caught', () => {
  const { out } = clean([{ type: 'multiple_choice', question: 'x', options: ['A','B','C','D'], correct: 'A', explanation: '' }])
  eq(out.length, 0)
})

t('true_false still normalises to a boolean', () => {
  const { out } = clean([{ type: 'true_false', question: 'x', correct: 'true', explanation: '' }])
  eq(out[0].correct, true)
})

t('gap_fill still passes', () => {
  const { out } = clean([{ type: 'gap_fill', question: 'a ______ b', correct: 'coração', explanation: '' }])
  eq(out.length, 1)
})

t('normalise still builds a reading payload end to end', () => {
  const res = normalise('reading', {
    duration_minutes: 18,
    passages: [{ label: 'Passage 1', text: 'Alpha runs first. Beta follows it closely.' }],
    questions: [
      { type: 'multiple_choice', question: 'q1', passage_ref: 'Passage 1', options: ['first','second','third','fourth','fifth'], correct: 'A', explanation: '' },
      { type: 'select_in_passage', question: 'q2', passage_ref: 'Passage 1', correct_sentence: 'Beta follows it closely.', explanation: '' },
      { type: 'text_completion', question: 'q3 ______', blanks: [{ options: ['one','two','three','four','five'], correct: '2' }], explanation: '' },
    ],
  })
  eq(res.questions.length, 3)
  eq(res.questions[1].correct, 1)
  ok(res.passages.length === 1)
})

console.log('\nPrompt construction')

t('section 1 asks for 12 questions, section 2 for 15', () => {
  ok(/exactly 12 questions/.test(greVerbalPrompt(1, 'average')))
  ok(/exactly 15 questions/.test(greVerbalPrompt(2, 'harder')))
})

t('section 1 is always pitched at average difficulty', () => {
  ok(/AVERAGE difficulty/.test(greVerbalPrompt(1, 'average')))
})

t('the RC/TC/SE counts sum to the section length', () => {
  for (const [n, shape] of Object.entries(m.GRE_SECTIONS)) {
    eq(shape.rc + shape.tc + shape.se, shape.questions, `section ${n} counts`)
    ok(shape.rc / shape.questions >= 0.45 && shape.rc / shape.questions <= 0.6,
      `section ${n}: passage-based share should sit near the half ETS states, got ${shape.rc}/${shape.questions}`)
  }
})

t('there are six Issue instruction variants and each is used verbatim', () => {
  eq(GRE_ISSUE_INSTRUCTIONS.length, 6)
  for (const v of GRE_ISSUE_INSTRUCTIONS) {
    const built = greIssuePrompt(v.key)
    ok(built.includes(v.directions), `variant ${v.key} directions must be embedded verbatim`)
  }
})

t('the Issue prompt forbids inventing a word count', () => {
  const built = greIssuePrompt('statement')
  ok(/Do NOT set word_count_min/.test(built))
  ok(!/500/.test(built), 'no invented length target may survive in the prompt')
})

t('an unknown variant key still yields one of the six', () => {
  const built = greIssuePrompt('nonsense')
  ok(GRE_ISSUE_INSTRUCTIONS.some(v => built.includes(v.directions)))
})

console.log(`\n${pass} passed, ${fail} failed\n`)
process.exit(fail ? 1 : 0)
