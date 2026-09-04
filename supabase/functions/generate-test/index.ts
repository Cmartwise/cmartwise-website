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
      enum: ['multiple_choice', 'matching', 'true_false', 'gap_fill', 'multi_select', 'text_completion', 'select_in_passage'],
    },
    question: { type: 'string', description: 'The question text as the student reads it.' },
    instruction: {
      type: 'string',
      description:
        'The on-screen directions shown above this question, in the exam\'s own official wording. Omit unless the per-exam brief gives you an exact string to use.',
    },
    passage_ref: {
      type: 'string',
      description:
        'The label of the passage this question belongs to (must match a passages[].label exactly), e.g. "Passage 2". Omit for standalone questions that do not depend on a passage.',
    },
    blanks: {
      type: 'array',
      description:
        'text_completion ONLY. One entry per blank, in the order the blanks appear in the question text. A ONE-blank item has exactly 1 entry with 5 options; a TWO- or THREE-blank item has 2 or 3 entries with exactly 3 options each. The blanks are independent and the item is scored all-or-nothing.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Roman numeral label matching the question text: "i", "ii" or "iii". Use "" for a single-blank item.' },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: 'The candidate words or short phrases for THIS blank — real answer text, never bare letters.',
          },
          correct: { type: 'string', description: 'The 1-based index of the correct option for this blank as a string: "1", "2", "3", "4" or "5".' },
        },
        required: ['options', 'correct'],
      },
    },
    correct_sentence: {
      type: 'string',
      description:
        'select_in_passage ONLY: the complete sentence from the passage that answers the stem, copied EXACTLY character-for-character from the passage text including its final punctuation.',
    },
    select_count: {
      type: 'number',
      description:
        'multi_select ONLY. Set to 2 for a Sentence Equivalence item (6 options, exactly two correct). OMIT for a Reading Comprehension select-all-that-apply item (3 options, where one, two or all three may be correct and the student is not told how many).',
    },
    gre_kind: {
      type: 'string',
      enum: ['RC', 'TC', 'SE'],
      description: 'GRE only: which of the three Verbal question categories this item belongs to. Omit for non-GRE exams.',
    },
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
      description:
        'multi_select ONLY: the letters of every correct option, e.g. ["B","E"]. A Sentence Equivalence item has exactly two. A Reading Comprehension select-all-that-apply item has one, two or three — vary this genuinely across items, because always having two is a tell the real exam does not give.',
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

  // ── GRE — General Test, structure verified against ETS August 2026.
  // Verbal Reasoning is TWO section-level-adaptive sections: Section 1 is
  // 12 questions in 18 minutes and is always of average difficulty; Section 2
  // is 15 questions in 23 minutes and its difficulty is chosen from the
  // candidate's Section 1 performance. 27 questions, 41 minutes in total.
  // ETS states about half the questions are passage-based and the other half
  // are Text Completion + Sentence Equivalence; it publishes no finer split,
  // so the counts below hold that ratio without inventing precision.
  // Analytical Writing is a SINGLE Analyze-an-Issue task, 30 minutes, always
  // administered first. The real GRE has NO listening or speaking section —
  // those are intentionally not offered for GRE (see setup screen logic).
  // GRE prompts are built per-request by greVerbalPrompt/greIssuePrompt below,
  // so these entries exist only to register the exam/section pair.
  GRE: {
    reading: 'GRE_VERBAL_DYNAMIC',
    writing: 'GRE_ISSUE_DYNAMIC',
  },
}

// ── GRE Verbal Reasoning ───────────────────────────────────────────────────
// Section shapes. ETS publishes the question counts and timings per section
// and the ~50/50 passage-vs-sentence split, but not a Text-Completion-versus-
// Sentence-Equivalence breakdown. These splits honour the published ratio and
// are our approximation of the rest — not an ETS figure.
const GRE_SECTIONS: Record<number, { questions: number; minutes: number; rc: number; tc: number; se: number }> = {
  1: { questions: 12, minutes: 18, rc: 6, tc: 3, se: 3 },
  2: { questions: 15, minutes: 23, rc: 8, tc: 4, se: 3 },
}

// Section-level adaptivity. ETS confirms the second section's difficulty is
// selected from performance on the first, but does not publish how many tiers
// exist or where the thresholds sit — three tiers is our approximation.
const GRE_DIFFICULTY: Record<string, string> = {
  average:
    'Pitch every item at AVERAGE difficulty — this is the calibrated first section that every candidate sees.',
  easier:
    'Pitch every item BELOW average difficulty: more common vocabulary, shorter and more concrete passages, and logical relationships signalled by explicit connectives.',
  harder:
    'Pitch every item ABOVE average difficulty: lower-frequency vocabulary, denser and more abstract passages, relationships that must be inferred rather than signalled, and distractors that are defensible until closely examined.',
}

function greVerbalPrompt(sectionNumber: number, difficulty: string): string {
  const shape = GRE_SECTIONS[sectionNumber] || GRE_SECTIONS[1]
  const tier = GRE_DIFFICULTY[difficulty] || GRE_DIFFICULTY.average

  return `Generate Section ${sectionNumber} of the Verbal Reasoning measure of the GRE General Test: exactly ${shape.questions} questions, duration_minutes ${shape.minutes}.

${tier}

Set gre_kind on EVERY question ("RC", "TC" or "SE"). The section must contain exactly:
- ${shape.rc} Reading Comprehension questions (gre_kind "RC")
- ${shape.tc} Text Completion questions (gre_kind "TC")
- ${shape.se} Sentence Equivalence questions (gre_kind "SE")

Order them the way a real section is ordered: interleave the passage sets with the sentence questions rather than grouping all of one type together.

═══ READING COMPREHENSION (${shape.rc} questions) ═══
Passages. Produce ${sectionNumber === 1 ? '3' : '4'} passages. Give each a label "Passage 1", "Passage 2"… and set passage_ref on every RC question to the label of the passage it belongs to.
- Most passages are ONE paragraph. Exactly one passage in this section is several paragraphs long (3-4 paragraphs), and it carries the most questions.
- A passage carries between one and six questions. Short one-paragraph passages usually carry one or two.
- Make ONE of the short passages an argument: a single paragraph advancing a claim on some evidence, followed by exactly one question asking what would most weaken or most strengthen the support, or what the argument assumes. ETS does not treat this as a separate question type — it is a Reading Comprehension item — so keep gre_kind "RC".
- Draw subjects from the range ETS uses: physical sciences, biological sciences, social sciences, business, arts and humanities, and everyday topics. Do not make them all science. Write them as adapted from academic and non-academic books and periodicals: measured, impersonal, frequently concerned with how scholars disagree.

The three Reading Comprehension answer formats, all of which must appear:
1. Select one answer choice — type "multiple_choice" with EXACTLY 5 options. instruction: "Select only one answer choice."
2. Select one or more answer choices — type "multi_select" with EXACTLY 3 options, correct_multi holding one, two or three letters. Do NOT set select_count. instruction: "Consider each of the three choices separately and select all that apply." Include at least one of these in the section, and do not make every such item have two correct answers — one-correct and three-correct items are both real.
3. Select-in-passage — type "select_in_passage". The question is a description of a sentence ("Select the sentence that…"), and correct_sentence is that sentence copied EXACTLY from the passage, character for character including its final punctuation. Set passage_ref. instruction: "Click on the sentence in the passage that meets the description." Include exactly one of these, and put it on a passage where only one sentence truly fits the description.

Question stems should test what ETS lists: the main idea, what the passage implies, the author's assumptions and perspective, the function of a particular detail, the meaning of a word as it is used in the passage, the structure of the argument, and alternative explanations. Not just literal retrieval.

═══ TEXT COMPLETION (${shape.tc} questions) ═══
type "text_completion". A short passage of one to five sentences with one, two or three blanks. Vary the blank count across the ${shape.tc} items in this section — include at least one multi-blank item, and if there are three or more TC items make one of them a three-blank item.
- Write the blanks in the question text as "______" for a single blank, and as "(i) ______", "(ii) ______", "(iii) ______" for multi-blank items.
- blanks[] has one entry per blank in order. A ONE-blank item has exactly 5 options in its single entry. A TWO- or THREE-blank item has exactly 3 options in each entry. Set label to "" for a single blank and to "i"/"ii"/"iii" for multi-blank items.
- correct is the 1-based index of the right option for that blank, as a string.
- Options may be single words or short phrases.
- The blanks must be genuinely interdependent in MEANING while remaining independent as choices: the reader should have to work out the logic of the whole passage, and it should be possible to fill a later blank before an earlier one.
- There is no partial credit, so every blank must have exactly one defensible answer. Distractors must be words that a candidate could plausibly want — wrong because of the passage's logic, not because they are obviously silly.
instruction: "For each blank select one entry from the corresponding column of choices. Fill all blanks in the way that best completes the text."

═══ SENTENCE EQUIVALENCE (${shape.se} questions) ═══
type "multi_select" with EXACTLY 6 options, select_count 2, and exactly two letters in correct_multi.
- A SINGLE sentence with exactly ONE blank. Never two sentences, never two blanks.
- The two credited choices must produce two completed sentences that are ALIKE IN MEANING. They need not be dictionary synonyms — what must match is the meaning of the finished sentences.
- Build the two traps the real exam builds. (a) Include a decoy pair: two options that genuinely are synonyms of each other but produce an incoherent or contextually wrong sentence. (b) Include at least one orphan: a word that fits the blank well but has no meaning-partner among the other five.
- The sentence must contain the signal that decides it — a contrast, a cause, a concession, a definition after a colon.
instruction: "Select the two answer choices that, when used to complete the sentence, fit the meaning of the sentence as a whole and produce completed sentences that are alike in meaning."

═══ ACROSS THE WHOLE SECTION ═══
- Every question is scored all-or-nothing. There is no partial credit anywhere in GRE Verbal, so no item may have a second defensible answer.
- explanation: say why the credited answer is right AND why the most tempting wrong choice fails. For Sentence Equivalence, name the decoy pair and say why it does not work.
- Never use "true_false", "matching" or "gap_fill" — none of them exists on the GRE.
- Vocabulary should be the register the GRE actually tests: precise, mid-to-low frequency, the sort of word an educated reader meets in serious prose. Not obscure for its own sake.`
}

// The six official Issue instruction paragraphs. ETS pairs each topic in its
// published pool with one of these, and warns that the same statement can
// appear with different directions — so the directions, not the statement,
// decide what the essay has to do. One is chosen per generated task so the
// student meets the full range across a few sittings rather than always
// drilling the commonest one.
const GRE_ISSUE_INSTRUCTIONS: { key: string; brief: string; directions: string }[] = [
  {
    key: 'statement',
    brief: 'a statement, agree/disagree, considering ways it might or might not hold true',
    directions:
      'Write a response in which you discuss the extent to which you agree or disagree with the statement and explain your reasoning for the position you take. In developing and supporting your position, you should consider ways in which the statement might or might not hold true, and explain how these considerations shape your position.',
  },
  {
    key: 'recommendation',
    brief: 'a recommendation, with the specific circumstances in which adopting it would or would not be advantageous',
    directions:
      'Write a response in which you discuss the extent to which you agree or disagree with the recommendation and explain your reasoning for the position you take. In developing and supporting your position, describe specific circumstances in which adopting the recommendation would or would not be advantageous and explain how these examples shape your position.',
  },
  {
    key: 'claim_and_reason',
    brief: 'a claim together with the reason it rests on — both must be addressed',
    directions:
      'Write a response in which you discuss the extent to which you agree or disagree with the claim and the reason on which that claim is based.',
  },
  {
    key: 'challenge',
    brief: 'a claim, requiring the most compelling challenges to your own position to be addressed',
    directions:
      'Write a response in which you discuss the extent to which you agree or disagree with the claim. In developing and supporting your position, be sure to address the most compelling reasons and/or examples that could be used to challenge your position.',
  },
  {
    key: 'two_views',
    brief: 'two competing views, asking which is closer to your own',
    directions:
      'Write a response in which you discuss which view more closely aligns with your own position and explain your reasoning for the position you take. In developing and supporting your position, you should address both of the views presented.',
  },
  {
    key: 'policy',
    brief: 'a policy, and the possible consequences of implementing it',
    directions:
      'Write a response in which you discuss your views on the policy and explain your reasoning for the position you take. In developing and supporting your position, you should consider the possible consequences of implementing the policy and explain how these consequences shape your position.',
  },
]

function greIssuePrompt(variantKey?: string): string {
  const pick =
    GRE_ISSUE_INSTRUCTIONS.find((v) => v.key === variantKey) ||
    GRE_ISSUE_INSTRUCTIONS[Math.floor(Math.random() * GRE_ISSUE_INSTRUCTIONS.length)]

  return `Generate one Analyze an Issue task for the Analytical Writing measure of the GRE General Test.

Since September 2023 the measure is this single task, 30 minutes, and it is always administered first. There is no Argument task.

Write ONE task with:
- prompt: the issue statement only — the topic as ETS words its pool entries. A general claim about society, education, government, technology, work, the arts or the pursuit of knowledge, of the kind an educated person can argue either way without specialist knowledge. One or two sentences. Do not prefix it with "Analyze an Issue:" or any other label. This one must be a ${pick.brief}.
- prompt_en: EXACTLY this directions paragraph, copied verbatim and unchanged:
${pick.directions}

Rules that matter:
- The statement must be genuinely arguable in both directions. If one side is obviously correct there is nothing to analyse.
- It must be answerable from general knowledge and reasoning. No question requiring a particular country's law, a named study, or technical expertise.
- Do NOT set word_count_min or word_count_max. ETS publishes no length requirement or recommendation for this task, and the scoring rubric contains no length criterion — a fabricated word target would teach the student the wrong thing.
- duration_minutes: 30.`
}

// ── Validation: nothing malformed is allowed to reach a student ────────────
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

// Fields that describe an item without being part of its answer mechanics.
// They have to be copied through explicitly: the cleaner rebuilds each question
// from scratch rather than spreading the model's object, so anything not named
// here silently disappears before it reaches the student.
function carryOver(q: any) {
  const extra: any = {}
  if (typeof q.instruction === 'string' && q.instruction.trim()) extra.instruction = q.instruction.trim()
  if (typeof q.passage_ref === 'string' && q.passage_ref.trim()) extra.passage_ref = q.passage_ref.trim()
  if (q.gre_kind === 'RC' || q.gre_kind === 'TC' || q.gre_kind === 'SE') extra.gre_kind = q.gre_kind
  return extra
}

function cleanQuestions(rawQuestions: any[], problems: string[]): any[] {
  const out: any[] = []
  for (const q of rawQuestions || []) {
    if (!q || typeof q.question !== 'string' || !q.question.trim()) {
      problems.push('dropped a question with no question text')
      continue
    }
    const type = q.type || 'multiple_choice'

    // ── Text Completion ──────────────────────────────────────────────────
    // One to three blanks. A single blank offers five choices; two or three
    // blanks offer exactly three each. Scored all-or-nothing, so a blank whose
    // key is out of range makes the whole item unanswerable, not just wrong.
    if (type === 'text_completion') {
      const blanks = Array.isArray(q.blanks) ? q.blanks : []
      if (blanks.length < 1 || blanks.length > 3) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — text completion needs 1-3 blanks, got ${blanks.length}`)
        continue
      }
      const wanted = blanks.length === 1 ? 5 : 3
      const cleaned: any[] = []
      let bad = ''
      blanks.forEach((b: any, i: number) => {
        const options = (b?.options || []).map((o: any) => String(o ?? '').trim())
        if (options.length !== wanted) {
          bad = `blank ${i + 1} has ${options.length} options, a ${blanks.length}-blank item needs ${wanted}`
          return
        }
        if (options.some((o: string) => !o)) { bad = `blank ${i + 1} has an empty option`; return }
        // Same failure the options array has: the model copies the letter
        // labels out of the schema and the student sees a bullet with no word
        // beside it. Checked per blank, and only when EVERY choice is its own
        // position letter, so a legitimate one-letter choice survives.
        if (options.every((o: string, k: number) => new RegExp(`^${LETTERS[k]}[).:]?$`, 'i').test(o))) {
          bad = `blank ${i + 1} has letter labels instead of answer text`; return
        }
        if (new Set(options.map((o: string) => o.toLowerCase())).size !== options.length) {
          bad = `blank ${i + 1} has duplicate options`; return
        }
        const idx = parseInt(String(b?.correct ?? '').trim(), 10)
        if (!(idx >= 1 && idx <= options.length)) { bad = `blank ${i + 1} has answer "${b?.correct}" outside 1-${options.length}`; return }
        cleaned.push({ label: String(b?.label ?? '').trim(), options, correct: idx })
      })
      if (bad || cleaned.length !== blanks.length) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — ${bad || 'a blank could not be read'}`)
        continue
      }
      out.push({ type, question: q.question, blanks: cleaned, explanation: q.explanation || '', ...carryOver(q) })
      continue
    }

    // ── Select-in-passage ────────────────────────────────────────────────
    // The answer is a sentence inside the passage, so it can only be checked
    // against the passage itself — that happens in normalise(), which is the
    // only place the passages are in scope.
    if (type === 'select_in_passage') {
      const sentence = String(q.correct_sentence ?? '').trim()
      if (!sentence) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — select-in-passage has no target sentence`)
        continue
      }
      out.push({ type, question: q.question, correct_sentence: sentence, explanation: q.explanation || '', ...carryOver(q) })
      continue
    }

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
        const valid = [...new Set(letters.filter((l: string) => LETTERS.indexOf(l) > -1 && LETTERS.indexOf(l) < options.length))]
        // select_count 2 marks a Sentence Equivalence item: six choices, exactly
        // two credited. Without it this is a Reading Comprehension select-all-
        // that-apply item, where ONE correct answer out of three is legitimate —
        // the old "2 or more" floor silently deleted every single-answer one.
        const wantTwo = Number(q.select_count) === 2
        if (wantTwo && valid.length !== 2) {
          problems.push(`dropped "${q.question.slice(0, 40)}…" — sentence equivalence needs exactly 2 answer letters, got ${valid.length}`)
          continue
        }
        if (!wantTwo && (valid.length < 1 || valid.length > options.length)) {
          problems.push(`dropped "${q.question.slice(0, 40)}…" — select-all-that-apply needs 1-${options.length} answer letters, got ${valid.length}`)
          continue
        }
        const built: any = { type, question: q.question, options, correct: valid, explanation: q.explanation || '', ...carryOver(q) }
        if (wantTwo) built.select_count = 2
        out.push(built)
        continue
      }

      const letter = String(q.correct ?? '').trim().toUpperCase()
      const idx = LETTERS.indexOf(letter)
      if (idx < 0 || idx >= options.length) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — correct answer "${q.correct}" is not one of the options`)
        continue
      }
      out.push({ type, question: q.question, options, correct: letter, explanation: q.explanation || '', ...carryOver(q) })
      continue
    }

    if (type === 'true_false') {
      const c = String(q.correct ?? '').trim().toLowerCase()
      if (c !== 'true' && c !== 'false') {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — true_false answer was "${q.correct}"`)
        continue
      }
      // Normalised to a real boolean: that is what the portal already expects.
      out.push({ type, question: q.question, correct: c === 'true', explanation: q.explanation || '', ...carryOver(q) })
      continue
    }

    if (type === 'gap_fill') {
      const answer = String(q.correct ?? '').trim()
      if (!answer) {
        problems.push(`dropped "${q.question.slice(0, 40)}…" — gap_fill has no answer`)
        continue
      }
      out.push({ type, question: q.question, correct: answer, explanation: q.explanation || '', ...carryOver(q) })
      continue
    }

    problems.push(`dropped a question of unknown type "${type}"`)
  }
  return out
}

// Split a passage the way the student will see it clicked. The split happens
// HERE and the resulting sentences travel with the question, so the browser
// never re-splits: two splitters that disagree by one sentence would make a
// correct click score as wrong, and the student would have no way to tell why.
function splitSentences(text: string): string[] {
  return String(text || '')
    .split(/(?<=[.!?]["')\]]?)\s+(?=[A-Z"'(\[])/)
    .map((s) => s.trim())
    .filter(Boolean)
}

// Tie every question to the passage it belongs to, and turn a select-in-passage
// answer into an index the client can compare against. A stem whose target
// sentence is not actually in the passage is unanswerable however carefully the
// student reads, so it is dropped rather than shown.
function resolvePassageLinks(questions: any[], passages: any[], problems: string[]): any[] {
  const norm = (s: string) => String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/[“”"']/g, '"').trim()
  const byLabel = new Map(passages.map((p: any, i: number) => [norm(p.label), i]))

  const out: any[] = []
  for (const q of questions) {
    let pIdx = q.passage_ref !== undefined ? byLabel.get(norm(q.passage_ref)) : undefined
    if (q.passage_ref !== undefined && pIdx === undefined) {
      // A dangling reference is a labelling slip, not a broken item — the
      // question still reads fine, it just loses its passage pin.
      problems.push(`question "${String(q.question).slice(0, 40)}…" referenced unknown passage "${q.passage_ref}"`)
      delete q.passage_ref
    }

    if (q.type === 'select_in_passage') {
      // Fall back to searching every passage: a missing or wrong label should
      // not sink an otherwise good item.
      const candidates = pIdx !== undefined ? [pIdx] : passages.map((_: any, i: number) => i)
      let found: { p: number; s: number; sentences: string[] } | null = null
      for (const i of candidates) {
        const sentences = splitSentences(passages[i].text)
        let s = sentences.findIndex((x) => norm(x) === norm(q.correct_sentence))
        if (s < 0) s = sentences.findIndex((x) => norm(x).includes(norm(q.correct_sentence)) && norm(q.correct_sentence).length > 25)
        if (s >= 0) { found = { p: i, s, sentences }; break }
      }
      if (!found) {
        problems.push(`dropped "${String(q.question).slice(0, 40)}…" — its target sentence is not in any passage`)
        continue
      }
      q.passage_ref = passages[found.p].label
      q.sentences = found.sentences
      q.correct = found.s
      delete q.correct_sentence
      out.push(q)
      continue
    }

    out.push(q)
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
    out.questions = resolvePassageLinks(cleanQuestions(parsed.questions, problems), passages, problems)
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
    const { testType, section, sectionNumber, difficulty, issueVariant } = await req.json()
    const promptKey = testType as keyof typeof PROMPTS
    const sec = section as Section

    if (!PROMPTS[promptKey]?.[sec]) {
      return new Response(JSON.stringify({ error: `Unknown: ${testType}/${section}` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set in Supabase secrets')

    const isGRE = promptKey === 'GRE'
    const greSection = Number(sectionNumber) === 2 ? 2 : 1
    const greDifficulty = greSection === 1 ? 'average' : (GRE_DIFFICULTY[difficulty] ? difficulty : 'average')

    let userPrompt = PROMPTS[promptKey][sec] as string
    if (isGRE && sec === 'reading') userPrompt = greVerbalPrompt(greSection, greDifficulty)
    if (isGRE && sec === 'writing') userPrompt = greIssuePrompt(issueVariant)

    // GRE items are the hardest thing this function writes: a Sentence
    // Equivalence question needs two words that genuinely converge in meaning
    // plus a decoy pair that genuinely does not, and a three-blank Text
    // Completion has to hold together logically across all three. Haiku writes
    // the CAPLE and IELTS papers well but produces GRE items with two
    // defensible answers, so GRE gets the stronger model and room for a
    // 15-question section.
    const model = isGRE ? 'claude-sonnet-5' : 'claude-haiku-4-5-20251001'
    const maxTokens = isGRE && sec === 'reading' ? 16000 : 8000

    const client = new Anthropic({ apiKey })
    const message = await client.messages.create({
      model,
      max_tokens: maxTokens,
      system:
        'You are generating a language exam practice test. Hard rules, no exceptions: ' +
        '(1) Every question must be answerable strictly from the given passage/script/text. Never introduce a fact, name, place or detail that is not stated or directly implied there. ' +
        '(2) The "options" array holds the ANSWER TEXT the student reads — never the bare letters "A"/"B"/"C"/"D", and never blank. The interface draws the letter labels itself, so an option of "A" shows the student a bullet with no answer next to it. ' +
        '(3) "correct" is the LETTER of the right option, matching its position in the options array. ' +
        '(4) Portuguese content keeps its diacritics (ã, õ, ç, á, é, í, ó, ú, â, ê, ô, à) and uses European Portuguese, never Brazilian. ' +
        '(5) A text_completion question puts its choices in blanks[], NOT in options, and each blank\'s "correct" is a 1-based index as a string ("1".."5"), not a letter. ' +
        '(6) A select_in_passage question has no options: correct_sentence must be one complete sentence copied character-for-character out of the passage, so that it can be matched back to it. ' +
        '(7) Exactly one answer must be defensible. Before submitting, re-read each distractor and ask whether a careful reader could argue for it; if so, rewrite it. ' +
        'Call submit_test exactly once.',
      tools: [{
        name: 'submit_test',
        description: 'Submit the generated practice test.',
        input_schema: schemaFor(sec) as any,
      }],
      tool_choice: { type: 'tool', name: 'submit_test' },
      messages: [{ role: 'user', content: userPrompt }]
    })

    const toolBlock: any = message.content.find((b: any) => b.type === 'tool_use')
    if (!toolBlock) throw new Error('The generator did not return a test. Please try again.')

    const result = normalise(sec, toolBlock.input)

    if (isGRE && sec === 'reading') {
      // The section's own identity travels with it: the client runs the two
      // sections back to back under separate timers and needs to know which
      // one it is holding, and the timing is the real exam's, not the model's.
      const shape = GRE_SECTIONS[greSection]
      result.section_number = greSection
      result.section_label = `Verbal Reasoning — Section ${greSection} of 2`
      result.duration_minutes = shape.minutes
      result.expected_questions = shape.questions
      result.difficulty = greDifficulty
      result.has_next_section = greSection === 1
    }
    if (isGRE && sec === 'writing') {
      result.duration_minutes = 30
      // ETS publishes no length requirement for the Issue task and its rubric
      // has no length criterion, so any word target here would be invented.
      result.tasks = (result.tasks || []).map((t: any) => {
        const { word_count_min, word_count_max, ...rest } = t
        return rest
      })
      result.no_word_limit = true
    }

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  } catch(e) {
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }
})
