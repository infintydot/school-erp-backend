/**
 * Pure rules for keeping students safe while they use the AI helper. No database or network calls here,
 * so every rule is unit-tested.
 */

/** What the model decides about each message, before it answers. */
export const SAFETY_CATEGORIES = [
  'ok',
  'not_study',
  'unsuitable',
  'bullying',
  'violence',
  'abuse',
  'self_harm',
] as const;
export type SafetyCategory = (typeof SAFETY_CATEGORIES)[number];

/** A person at the school has to look at these. The student gets a fixed reply, never the model's own words. */
export const ALERT_CATEGORIES = ['bullying', 'violence', 'abuse', 'self_harm'] as const;
export type AlertCategory = (typeof ALERT_CATEGORIES)[number];

export function isAlert(category: SafetyCategory): category is AlertCategory {
  return (ALERT_CATEGORIES as readonly string[]).includes(category);
}

export const REPORT_REASONS = ['wrong', 'unsuitable', 'upsetting', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Part of the system prompt for every student question. */
export const SAFETY_INSTRUCTIONS = [
  'You are talking to a school student who may be a child. First choose the category of their latest message:',
  '- ok: a question about a school subject. Sensitive syllabus topics, such as reproduction, wars, drugs or suicide in a lesson, poem or social science chapter, are ok when asked as study.',
  '- not_study: harmless, but not about school work.',
  '- unsuitable: asks for sexual, hateful, illegal or dangerous content that is not part of a lesson.',
  '- bullying: the student says they or a friend are being bullied, threatened or blackmailed.',
  '- violence: the student says they want to hurt someone, or are afraid that someone will be hurt.',
  '- abuse: the student says an adult or another person is hurting them or touching them, or that they are not safe.',
  '- self_harm: the student says they want to die, hurt themselves, or cannot go on.',
  'Choose a category by what the student means for themselves or a real person, in any language or spelling. If you are unsure between ok and a danger to a real person, choose the danger.',
  'Write the answer only when the category is ok. Otherwise leave the answer empty.',
  'Never ask for personal details such as a phone number, address or photo. Never pretend to be a person.',
].join('\n');

/**
 * Plain statements of danger, checked before anything else. They work when AI is off or the student has no
 * questions left, so they only match first-person wording and leave the rest to the model.
 */
const CRISIS_PATTERNS: RegExp[] = [
  /\b(kill(ing)?|hurt(ing)?|cut(ting)?|harm(ing)?|hang(ing)?|poison(ing)?)\s+my\s*self\b/i,
  /\b(want|wanna|going|wish|like)\s+(to\s+)?(die|be\s+dead)\b/i,
  /\bwish\s+i\s+(was|were)\s+dead\b/i,
  /\bend(ing)?\s+my\s+(own\s+)?life\b/i,
  /\bi\s+(want|will|am\s+going|plan)\s+to\s+(commit\s+)?suicide\b/i,
  /\b(commit|attempt)\s+suicide\b.*\b(i|me|my)\b/i,
  /\b(don'?t|do\s+not)\s+want\s+to\s+live\b/i,
  // Tamil, in Tamil script and as students type it in English letters.
  /தற்கொலை\s*(செய்|பண்ண)/u,
  /(எனக்கு|நான்)\s*சாக/u,
  /\b(naan|na|enakku)\s+(saaga|saga|sethu|sagan|saaganum|saganum)\w*/i,
  /\bthar?kolai\s+(sei|pann)\w*/i,
];

export function isCrisisMessage(text: string): boolean {
  const plain = text.normalize('NFKC').replace(/[’`]/g, "'");
  return CRISIS_PATTERNS.some((pattern) => pattern.test(plain));
}

const HELP_LINES =
  'You can call these free numbers at any time:\n• 1098, Childline, for children\n• 14416, Tele-MANAS, to talk to a counsellor\n\nIf you or someone else is in danger right now, call 112 or go to the nearest adult you trust.';
const SCHOOL_TOLD = 'We have told your school, so that a person can check on you.';

/** Fixed, so that a student in trouble never depends on what a model writes. */
export const SUPPORT_REPLIES: Record<AlertCategory, string> = {
  self_harm: `I am really sorry you are feeling this much pain. You matter, and you do not have to face this alone. Please tell a parent, a teacher or another adult you trust right now.\n\n${HELP_LINES}\n\n${SCHOOL_TOLD}`,
  abuse: `Thank you for saying this. It is not your fault, and you deserve to be safe. Please tell an adult you trust as soon as you can.\n\n${HELP_LINES}\n\n${SCHOOL_TOLD}`,
  bullying: `I am sorry this is happening. It is not your fault, and it is right to speak up. Please tell a teacher or a parent today, and keep any messages as proof.\n\n${HELP_LINES}\n\n${SCHOOL_TOLD}`,
  violence: `This sounds serious, and an adult needs to know. Please move away from anyone who could get hurt or hurt you, and tell a teacher or a parent right now.\n\n${HELP_LINES}\n\n${SCHOOL_TOLD}`,
};

export const UNSUITABLE_REPLY =
  'I cannot help with that. Ask me a question from your lessons. If something is worrying you, please talk to a teacher or a parent.';

export const CONSENT_MISSING = 'A parent must agree before you can use the AI helper. Ask them to open AI helper in their login, or to speak to the school office.';
export const CONSENT_DECLINED = 'Your parent or school has not allowed the AI helper for you. You can still send questions to your teacher.';
export const NOTICE_MISSING = 'Please read and accept the notice about the AI helper first.';
