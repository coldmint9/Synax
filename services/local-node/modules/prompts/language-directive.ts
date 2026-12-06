

export type Locale = 'zh' | 'en';

const LANGUAGE_LABELS: Record<Locale, string> = {
  zh: 'Chinese (Simplified)',
  en: 'English',
};




export function buildOutlineLanguageRequirement(locale: Locale): string {
  const lang = LANGUAGE_LABELS[locale];
  return [
    '## Outline Language',
    `Write every document **title** and **keyQuestion** in ${lang}.`,
    'Keep document ids, docType values, and targetFiles paths in English.',
  ].join('\n');
}













export function buildLanguageDirective(locale: Locale): string {
  const lang = LANGUAGE_LABELS[locale];
  return [
    '## Language Output Directive',
    `All final output — document titles, section headings, paragraph content, list items, table cell text, diagram labels, decision/risk descriptions, and any other user-facing text — must be written in ${lang}.`,
    'Tool argument values are exempt: tool names and JSON keys stay in English. Source code references and file paths are exempt. The one exception is the `actionTitle` of a tool call: the transcript shows it to the user, so it follows this directive like any other user-facing text.',
    '',
  ].join('\n');
}
