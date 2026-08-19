import Anthropic from 'npm:@anthropic-ai/sdk@0.27.3'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Every spec below mirrors the REAL exam it's named after — official component
// structure, item types, word counts and part order — verified against CAPLE
// (CIPLE/DEPLE/DIPLE), IELTS (British Council/IDP) and ETS (GRE) sources,
// July 2026, re-confirmed August 2026. Where the real exam requires a second
// live candidate (CAPLE speaking tests are paired) or isn't practical in a
// browser (GRE has no listening/speaking at all), the practice version is
// adapted — see inline notes.
//
// 2026-08-19: rewritten to use tool-use instead of "return raw JSON". Two bugs
// forced this. (1) The old schema showed options as ["A","B","C","D"], which is
// how a schema conventionally denotes "four options" — but the model kept
// taking it literally and returning the letters AS the option text, so students
// saw a lettered bullet with no answer next to it. (2) Free-text JSON
// occasionally failed to parse. Placeholders below now spell out that the
// option array holds ANSWER TEXT, and a validation pass rejects letter-only or
// empty options before they can ever reach a student.

type Section = 'reading' | 'listening' | 'writing' | 'speaking'

// ── Shared building blocks for the tool schemas ────────────────────────────
const questionSchema = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      enum: ['multiple_choice', 'matching', 'true_false', 'gap_fill', 'multi_select'],
    },
    question: { type: 'string', description: 'The question text as the student reads it.' },
    options: {
      type: 'array',
      items: { type: 'string' },
      description:
        'The ANSWER TEXTS the student chooses between — the actual wording of each answer, e.g. ["7h-20h","8h-18h","Fechado","9h-17h"]. NEVER the letters "A","B","C","D": the interface adds the letter labels itself. Omit entirely for true_false and gap_fill.',
    },
    correct: {
      type: 'string',
      description:
        'For multiple_choice/matching: the single letter of the correct option ("A","B","C","D","E"). For true_false: "true" or "false". For gap_fill: the exact missing word(s).',
    },
    correct_multi: {
      type: 'array',
      items: { type: 'string' },
      description: 'multi_select ONLY: the letters of every correct option, e.g. ["B","E"].',
    },
    explanation: {
      type: 'string',
      description: 'One sentence explaining why the answer is right, referencing the text.',
    },
  },
  required: ['type', 'question', 'explanation'],
}

const passagesSchema = {
  type: 'array',
  description:
    'Each reading text as its OWN entry. Never concatenate several texts into one entry — the student sees each entry as a separate visually-boxed text.',
  items: {
    type: 'object',
    properties: {
      label: {
        type: 'string',
        description: 'Short heading for this text, e.g. "Texto A", "Texto B", "Passage 1". Empty string if the exam has only one unlabelled text.',
      },
      text: { type: 'string', description: 'The text itself. Use real line breaks inside it where the original would have them (e.g. between a shop\'s opening hours and its address).' },
    },
    required: ['label', 'text'],
  },
}

const trackSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      context: { type: 'string' },
      script: { type: 'string' },
      questions: { type: 'array', items: questionSchema },
    },
    required: ['id', 'title', 'script', 'questions'],
  },
}

const taskSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'Omit for normal writing tasks; use "rewrite" for a sentence-transformation task.' },
      prompt: { type: 'string' },
      prompt_en: { type: 'string' },
      word_count_min: { type: 'number' },
      word_count_max: { type: 'number' },
    },
    required: ['prompt', 'prompt_en'],
  },
}

const partSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['interaction', 'roleplay', 'discussion', 'negotiation', 'reaction', 'opinion', 'describe_image'] },
      instruction: { type: 'string' },
      prompts: {
        type: 'array',
        items: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
      },
      topic: { type: 'string' },
      topic_en: { type: 'string' },
      prep_time_seconds: { type: 'number' },
      speak_time_seconds: { type: 'number' },
      speak_time_seconds_per_prompt: { type: 'number' },
    },
    required: ['type', 'instruction'],
  },
}

function schemaFor(section: Section) {
  const base: any = { type: 'object', properties: { duration_minutes: { type: 'number' } }, required: ['duration_minutes'] }
  if (section === 'reading') {
    base.properties.passages = passagesSchema
    base.properties.questions = { type: 'array', items: questionSchema }
    base.required.push('passages', 'questions')
  } else if (section === 'listening') {
    base.properties.tracks = trackSchema
    base.required.push('tracks')
  } else if (section === 'writing') {
    base.properties.tasks = taskSchema
    base.required.push('tasks')
  } else {
    base.properties.parts = partSchema
    base.properties.evaluation_rubric = { type: 'object', additionalProperties: { type: 'string' } }
    base.required.push('parts')
  }
  return base
}

// ── Per-exam instructions (content, not shape — shape lives in the schema) ──
const PROMPTS: Record<string, Partial<Record<Section, string>>> = {
  // ── CIPLE — A2, CAPLE. Real exam: Reading+Writing combined (1h15, 45%),
  // Listening (30m, 30%), Speaking (15m/pair, 25%). Pass mark 55%.
  CIPLE: {
    reading: `Generate a CIPLE (A2 Portuguese, CAPLE exam) reading test.
The real CIPLE reading component uses short everyday public texts (notices, ads, messages, e-mails) with two item types: multiple choice and simple matching. There is NO true/false item type in the real CIPLE reading exam — do not use it.
Produce 3 separate short everyday European Portuguese texts, each as its own passages entry labelled "Texto A", "Texto B", "Texto C" — for example a shop notice, a text message, and a small ad. About 120 words across all three. Inside a notice, put each line (opening hours, address, phone) on its own line.
Then 7 questions: 5 of type "multiple_choice" (4 options each) and 2 of type "matching" asking which text matches a description (e.g. "Em qual texto se fala de...?") — for those, the options are the text labels: ["Texto A","Texto B","Texto C"].
Use simple, everyday European Portuguese (A2 level). duration_minutes: 20.`,

    writing: `Generate a CIPLE (A2 Portuguese, CAPLE exam) writing test.
The real CIPLE writing component asks for two short texts: one very short message (25-35 words) and one slightly longer informal e-mail or letter (60-80 words).
Task 1: a short message or postcard, e.g. leaving a note for a friend — word_count_min 25, word_count_max 35.
Task 2: an informal e-mail or letter — word_count_min 60, word_count_max 80.
Prompts in European Portuguese, prompt_en in English. duration_minutes: 20.`,

    listening: `Generate a CIPLE (A2 Portuguese, CAPLE exam) listening test.
The real CIPLE listening component uses informal-register recordings (everyday phone calls, public announcements, simple instructions) and ONLY multiple-choice items — there is no true/false in the real CIPLE listening exam.
Two tracks: t1 (100-word informal European Portuguese dialogue or announcement, A2) with 4 multiple_choice questions, and t2 (same style, different everyday setting) with 3 multiple_choice questions. duration_minutes: 20.`,

    speaking: `Generate a CIPLE (A2 Portuguese, CAPLE exam) speaking test.
The real CIPLE oral exam has 3 parts done with an examiner (and normally a paired candidate): Part 1 personal introduction, Part 2 roleplay simulating a public/personal situation, Part 3 conversation about an everyday topic. Since this is solo practice, Part 2 is adapted into a monologue: the student is given the scenario and responds as if speaking to the other person.
Part 1: type "interaction", instruction "Fala sobre ti.", 3 prompts (name/origin, family, work or studies), speak_time_seconds_per_prompt 25.
Part 2: type "roleplay", instruction "Simula esta situação, como se estivesses a falar com a outra pessoa.", a simple everyday scenario as topic (+topic_en), prep_time_seconds 20, speak_time_seconds 40.
Part 3: type "discussion", instruction "Conversa com o examinador sobre este tema.", a simple everyday topic (+topic_en), prep_time_seconds 15, speak_time_seconds 35.
evaluation_rubric: fluency/vocabulary/grammar/communication descriptors at A2. duration_minutes: 10.`,
  },

  // ── DEPLE — B1, CAPLE. Real exam: Reading (30m, 25%), Writing (1h, 25%),
  // Listening (40m, 25%), Speaking (20m/pair, 25%). The one CAPLE level that
  // really does use true/false.
  DEPLE: {
    reading: `Generate a DEPLE (B1 Portuguese, CAPLE exam) reading test.
The real DEPLE reading component has global comprehension of everyday texts (ads, articles, letters, product labels) plus detailed comprehension of one press article. Item types used: multiple choice, matching, AND true/false (DEPLE is the one CAPLE level that does use true/false in reading).
Produce ONE passages entry, label "" — a ~200-word European Portuguese newspaper-style article or informative letter at B1.
Then 8 questions: 4 multiple_choice (4 options), 2 true_false, 2 matching (4 options) about details in the text. duration_minutes: 20.`,

    writing: `Generate a DEPLE (B1 Portuguese, CAPLE exam) writing test.
The real DEPLE writing component has two parts: Part I a longer text (narrating events, describing a situation, or a personal/institutional letter), Part II a short message or postcard.
Task 1: Part I — word_count_min 90, word_count_max 130.
Task 2: Part II short message or postcard — word_count_min 30, word_count_max 50.
Prompts in European Portuguese, prompt_en in English. duration_minutes: 30.`,

    listening: `Generate a DEPLE (B1 Portuguese, CAPLE exam) listening test.
The real DEPLE listening component uses dialogues plus radio-style informational texts (news, weather, cultural announcements), with multiple choice, matching, AND true/false items.
Track t1: context "Dialogue", a 130-word B1 European Portuguese dialogue, with 3 multiple_choice + 1 true_false.
Track t2: context "Radio news/weather bulletin", a 130-word radio-style monologue, with 2 multiple_choice + 1 matching. duration_minutes: 25.`,

    speaking: `Generate a DEPLE (B1 Portuguese, CAPLE exam) speaking test.
The real DEPLE oral exam has 3 sections done with an examiner (normally paired): personal identification interview, a roleplay simulating a professional/educational situation, and interaction based on information given just before the interview. Solo practice adapts the roleplay and reaction sections into monologues.
Part 1: type "interaction", instruction "Fala sobre ti.", 3 prompts (professional life or studies, free time, a recent important experience), speak_time_seconds_per_prompt 30.
Part 2: type "roleplay", instruction "Simula esta situação profissional ou de estudo.", a B1 work/study scenario as topic (+topic_en), prep_time_seconds 25, speak_time_seconds 45.
Part 3: type "reaction", instruction "Reage a esta informação, como farias na entrevista.", a short statement to react to as topic (+topic_en), prep_time_seconds 20, speak_time_seconds 40.
evaluation_rubric at B1. duration_minutes: 12.`,
  },

  // ── DIPLE — B2 (not B1 — verified against CAPLE July 2026), CAPLE.
  // Real exam: Reading (75m, 25%), Writing (75m, 25%), Listening (40m, 25%),
  // Speaking (20m/pair, 25%).
  DIPLE: {
    reading: `Generate a DIPLE (B2 Portuguese, CAPLE exam) reading test.
The real DIPLE reading component uses multiple choice, multiple matching, and completion (gap-fill) items — there is NO true/false in the real DIPLE reading exam.
Produce ONE passages entry, label "" — a 250-word European Portuguese text on current affairs or culture at B2.
Then 10 questions: 5 multiple_choice (4 options), 3 matching (4 options) about a detail or paragraph, 2 gap_fill where the question is a sentence from or about the passage with a word removed shown as "______" and correct is the missing word. duration_minutes: 30.`,

    writing: `Generate a DIPLE (B2 Portuguese, CAPLE exam) writing test.
The real DIPLE writing component has 3 parts: Part I a personal or institutional letter (160-180 words), Part II a narrative/descriptive/argumentative text chosen from 3 given topics (160-180 words — for practice, present ONE representative topic and mention in prompt_en that the real exam offers a choice of 3), Part III sentence rewriting/transformation, which is NOT scored by word count.
Task 1: letter — word_count_min 160, word_count_max 180.
Task 2: narrative/descriptive/argumentative — word_count_min 160, word_count_max 180, prompt_en must mention "(in the real exam you'd choose 1 of 3 topics)".
Task 3: type "rewrite", a Portuguese sentence to rewrite keeping the same meaning; prompt_en explains the transformation required. No word counts.
duration_minutes: 35.`,

    listening: `Generate a DIPLE (B2 Portuguese, CAPLE exam) listening test.
The real DIPLE listening component uses ONLY multiple-choice items — do not use true/false or other types.
Track t1: context "News or interview", 200-word B2 European Portuguese, 4 multiple_choice questions.
Track t2: a different B2 context, 200-word script, 3 multiple_choice questions. duration_minutes: 25.`,

    speaking: `Generate a DIPLE (B2 Portuguese, CAPLE exam) speaking test.
The real DIPLE oral exam has 3 parts done with an examiner and a paired candidate: personal identification interview, a negotiation/planning task between candidates, and reaction to one or more prompts given by the examiner beforehand. Solo practice adapts the negotiation into a monologue where the student proposes and justifies a plan.
Part 1: type "interaction", instruction "Fala sobre ti.", 3 prompts (professional/academic path, main interests, a recent challenge and how it was solved), speak_time_seconds_per_prompt 35.
Part 2: type "negotiation", instruction "Propõe e justifica um plano para esta situação, como se estivesses a negociar com outra pessoa.", a B2 planning/negotiation scenario as topic (+topic_en), prep_time_seconds 40, speak_time_seconds 70.
Part 3: type "reaction", instruction "Reage a este estímulo, como farias na entrevista.", a short statement or piece of information as topic (+topic_en), prep_time_seconds 30, speak_time_seconds 60.
evaluation_rubric at B2. duration_minutes: 15.`,
  },

  // ── IELTS — Academic. Real exam: Listening (30m, 40 Qs, 4 recordings),
  // Reading (60m, 40 Qs, 3 passages), Writing (60m, 2 tasks), Speaking
  // (11-14m, 3-part interview). Practice is scaled down in volume but keeps
  // the real item types and part structure.
  IELTS: {
    reading: `Generate an IELTS Academic Reading practice test.
The real IELTS Academic Reading test uses passages with a genuine mix of: multiple choice, True/False/Not Given, matching headings, and sentence/summary completion. Reproduce that mix (approximate "Not Given" as True/False where the text doesn't state something, but keep the type as "true_false").
Produce TWO passages entries, labelled "Passage 1" and "Passage 2", ~140 words each of academic English.
Then 10 questions: 4 multiple_choice (4 options), 3 true_false, 2 matching where the options are candidate headings (the actual heading wording, not letters), 1 gap_fill sentence-completion with "______". duration_minutes: 30.`,

    writing: `Generate an IELTS Academic Writing practice test.
Task 1 requires describing a graph/chart/table/diagram in at least 150 words — describe the data in words in the prompt, since the student sees no image. word_count_min 150, word_count_max 220.
Task 2 requires a discursive essay in at least 250 words on a debatable general topic. word_count_min 250, word_count_max 320.
duration_minutes: 60.`,

    listening: `Generate an IELTS Listening practice test.
The real IELTS Listening test moves from everyday social conversation to academic monologue, using multiple choice, note/form completion, and matching — true/false is NOT a real IELTS Listening item type, do not use it.
Track s1: title "Section 1", context "Everyday social conversation", 180-word British English dialogue, 3 multiple_choice + 1 gap_fill (note/form completion with "______").
Track s2: title "Section 2", context "Academic monologue/lecture", 200-word monologue in a more formal register, 3 multiple_choice + 1 matching. duration_minutes: 25.`,

    speaking: `Generate an IELTS Speaking test.
The real IELTS Speaking test is a 3-part interview: Part 1 introduction and familiar-topic questions, Part 2 a cue-card long turn (1 min prep, speak 1-2 min), Part 3 a discussion connected to the Part 2 topic.
Part 1: type "interaction", instruction "Part 1: Introduction and familiar topics.", 3 prompts, speak_time_seconds_per_prompt 30.
Part 2: type "opinion", instruction "Part 2: Speak for 1-2 minutes.", a cue-card topic (+topic_en giving the bullet points to cover), prep_time_seconds 60, speak_time_seconds 120.
Part 3: type "interaction", instruction "Part 3: Discussion connected to Part 2.", 3 abstract discussion prompts connected to the Part 2 topic, speak_time_seconds_per_prompt 60.
evaluation_rubric: fluency and coherence / lexical resource / grammatical range and accuracy / pronunciation. duration_minutes: 15.`,
  },

  // ── GRE — General Test. Real exam (since Sept 2023): Verbal Reasoning
  // (reading comprehension + text completion + sentence equivalence) and a
  // SINGLE Analyze-an-Issue essay (Argument task was removed). The real GRE
  // has NO listening or speaking section at all — those are intentionally
  // not offered for GRE in this app (see setup screen logic).
  GRE: {
    reading: `Generate a GRE Verbal Reasoning practice set.
Real GRE Verbal Reasoning mixes three item types: reading comprehension (passage-based multiple choice), text completion (a sentence with a blank, choose the best word), and sentence equivalence (choose the TWO answer choices that both fit the blank and produce sentences with a similar meaning).
Produce ONE passages entry, label "", a 220-word dense academic passage.
Then 7 questions:
- 3 multiple_choice with 5 options, passage-based; the explanation says why the right answer is right AND why the others fail.
- 2 multiple_choice with 5 options, each question prefixed "Text Completion: " and containing a standalone sentence (unrelated to the passage) with a blank shown as "______".
- 2 multi_select with exactly 6 options, each question prefixed "Sentence Equivalence: " with a standalone sentence and a "______" blank, where exactly TWO options are synonyms that both fit; put both letters in correct_multi. duration_minutes: 20.`,

    writing: `Generate a GRE Analytical Writing practice task.
Since 2023 the real GRE Analytical Writing section is a SINGLE "Analyze an Issue" essay, 30 minutes, no separate Argument task. ETS recommends roughly 500-600 words.
One task: prompt starts "Analyze an Issue: " followed by a general claim or opinion statement to discuss. prompt_en is the standard ETS instruction to discuss the extent of agreement/disagreement, explain reasoning, and address the most compelling counter-cases. word_count_min 500, word_count_max 650. duration_minutes: 30.`,
  },
}

// ── Validation: nothing malformed is allowed to reach a student ────────────
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

function cleanQuestions(rawQuestions: any[], problems: string[]): any[] {
  const out: any[] = []
  for (const q of rawQuestions || []) {
    if (!q || typeof q.question !== 'string' || !q.question.trim()) {
      problems.push('dropped a question with no question text')
      continue
    }
    const type = q.type || 'multiple_choice'

    if (type === 'multiple_choice' || type === 'matching' || type === 'multi_select') {
      const options = (q.options || []).map((o: any) => String(o ?? '').trim())
      if (options.length < 2) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — fewer than 2 options`)
        continue
      }
      if (options.some((o: string) => !o)) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — an option had no text`)
        continue
      }
      // THE bug this whole rewrite exists for: the model copies the letter
      // labels out of the schema as if they were the answers, so the student
      // sees a lettered bullet with nothing beside it. Detected as "EVERY
      // option is its own position letter" rather than "any option is a single
      // letter" — in Portuguese a one-letter option can be the real answer
      // (a/à/e/o are all words), and dropping those would be a worse bug.
      if (options.every((o: string, i: number) => new RegExp(`^${LETTERS[i]}[).:]?$`, 'i').test(o))) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — option text missing (letters only)`)
        continue
      }
      if (new Set(options.map((o: string) => o.toLowerCase())).size !== options.length) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — duplicate options`)
        continue
      }

      if (type === 'multi_select') {
        const letters = (q.correct_multi || []).map((l: any) => String(l ?? '').trim().toUpperCase())
        const valid = letters.filter((l: string) => LETTERS.indexOf(l) > -1 && LETTERS.indexOf(l) < options.length)
        if (valid.length < 2) {
          problems.push(`dropped "${q.question.slice(0, 40)}…" — multi_select needs 2+ valid answer letters`)
          continue
        }
        out.push({ type, question: q.question, options, correct: valid, explanation: q.explanation || '' })
        continue
      }

      const letter = String(q.correct ?? '').trim().toUpperCase()
      const idx = LETTERS.indexOf(letter)
      if (idx < 0 || idx >= options.length) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — correct answer "${q.correct}" is not one of the options`)
        continue
      }
      out.push({ type, question: q.question, options, correct: letter, explanation: q.explanation || '' })
      continue
    }

    if (type === 'true_false') {
      const c = String(q.correct ?? '').trim().toLowerCase()
      if (c !== 'true' && c !== 'false') {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — true_false answer was "${q.correct}"`)
        continue
      }
      // Normalised to a real boolean: that is what the portal already expects.
      out.push({ type, question: q.question, correct: c === 'true', explanation: q.explanation || '' })
      continue
    }

    if (type === 'gap_fill') {
      const answer = String(q.correct ?? '').trim()
      if (!answer) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — gap_fill has no answer`)
        continue
      }
      out.push({ type, question: q.question, correct: answer, explanation: q.explanation || '' })
      continue
    }

    problems.push(`dropped a question of unknown type "${type}"`)
  }
  return out
}

function normalise(section: Section, parsed: any) {
  const problems: string[] = []
  const out: any = { duration_minutes: parsed.duration_minutes || 20 }

  if (section === 'reading') {
    const passages = (parsed.passages || [])
      .map((p: any) => ({ label: String(p?.label ?? '').trim(), text: String(p?.text ?? '').trim() }))
      .filter((p: any) => p.text)
    if (!passages.length) throw new Error('The generated test had no reading text.')
    out.passages = passages
    // Kept so anything still reading the old flat field keeps working.
    out.passage = passages.map((p: any) => (p.label ? `${p.label}:\n${p.text}` : p.text)).join('\n\n')
    out.questions = cleanQuestions(parsed.questions, problems)
    if (out.questions.length < 3) throw new Error(`Only ${out.questions.length} usable question(s) were generated. Please try again.`)
  } else if (section === 'listening') {
    // Track ids must be unique: the portal groups questions by track id to
    // decide which audio player they sit under, so two tracks both called "t1"
    // would put the second track's questions against the first track's audio.
    const seen = new Set<string>()
    const tracks = (parsed.tracks || [])
      .map((t: any, i: number) => {
        let id = String(t?.id || '').trim() || `t${i + 1}`
        while (seen.has(id)) id += `_${i + 1}`
        seen.add(id)
        return { t, id }
      })
      .map(({ t, id }: any) => ({
        id,
        title: String(t?.title || 'Track').trim(),
        context: String(t?.context || '').trim(),
        script: String(t?.script || '').trim(),
        questions: cleanQuestions(t?.questions, problems),
      }))
      .filter((t: any) => t.script && t.questions.length)
    if (!tracks.length) throw new Error('The generated listening test had no usable tracks.')
    out.tracks = tracks
  } else if (section === 'writing') {
    const tasks = (parsed.tasks || []).filter((t: any) => t && String(t.prompt || '').trim())
    if (!tasks.length) throw new Error('The generated writing test had no tasks.')
    out.tasks = tasks
  } else {
    const parts = (parsed.parts || []).filter((p: any) => p && String(p.instruction || '').trim())
    if (!parts.length) throw new Error('The generated speaking test had no parts.')
    out.parts = parts
    out.evaluation_rubric = parsed.evaluation_rubric || {}
  }

  if (problems.length) out._dropped = problems
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { testType, section } = await req.json()
    const promptKey = testType as keyof typeof PROMPTS
    const sec = section as Section

    if (!PROMPTS[promptKey]?.[sec]) {
      return new Response(JSON.stringify({ error: `Unknown: ${testType}/${section}` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set in Supabase secrets')

    const client = new Anthropic({ apiKey })
    const message = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 8000,
      system:
        'You are generating a language exam practice test. Hard rules, no exceptions: ' +
        '(1) Every question must be answerable strictly from the given passage/script/text. Never introduce a fact, name, place or detail that is not stated or directly implied there. ' +
        '(2) The "options" array holds the ANSWER TEXT the student reads — never the bare letters "A"/"B"/"C"/"D", and never blank. The interface draws the letter labels itself, so an option of "A" shows the student a bullet with no answer next to it. ' +
        '(3) "correct" is the LETTER of the right option, matching its position in the options array. ' +
        '(4) Portuguese content keeps its diacritics (ã, õ, ç, á, é, í, ó, ú, â, ê, ô, à) and uses European Portuguese, never Brazilian. ' +
        'Call submit_test exactly once.',
      tools: [{
        name: 'submit_test',
        description: 'Submit the generated practice test.',
        input_schema: schemaFor(sec) as any,
      }],
      tool_choice: { type: 'tool', name: 'submit_test' },
      messages: [{ role: 'user', content: PROMPTS[promptKey][sec] as string }]
    })

    const toolBlock: any = message.content.find((b: any) => b.type === 'tool_use')
    if (!toolBlock) throw new Error('The generator did not return a test. Please try again.')

    const result = normalise(sec, toolBlock.input)

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  } catch(e) {
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }
})
