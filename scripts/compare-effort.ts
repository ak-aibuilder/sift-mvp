// Runs the same grounded Q&A questions at several reasoning-effort levels and
// writes every answer, its cited reviews and token use to a JSON file for review.
//
//   npx tsx scripts/compare-effort.ts [out.json] [efforts=low,medium]
//
// Needs LLM_API_KEY (or a network secret for the provider host). Uses the same
// answerQuestion path as the web app and A2A, so results match production.

import fs from 'node:fs';
import { loadLocalEnv } from './load-env';
import { answerQuestion } from '../lib/agent-core';

loadLocalEnv();

// [product id, question, expect]: 'answerable' if reviews discuss it, 'absent' if
// no review should support an answer (the model must say so, not invent one).
const QUESTIONS: [string, string, 'answerable' | 'absent'][] = [
  ['beauty-B09B9VR2RK', 'How long does the battery last between charges?', 'answerable'],
  ['beauty-B09B9VR2RK', 'Is it gentle on sensitive gums?', 'answerable'],
  ['beauty-B09B9VR2RK', 'Is it loud?', 'absent'],
  ['beauty-B08TMGNR1N', 'Does it hurt?', 'answerable'],
  ['beauty-B08TMGNR1N', 'How many sessions before you see results?', 'absent'],
  ['beauty-B08TMGNR1N', 'Does it work on dark skin?', 'answerable'],
  ['beauty-B08B81KHK3', 'Do the lashes stay on all day?', 'answerable'],
  ['beauty-B08B81KHK3', 'Is the eyeliner easy to remove?', 'answerable'],
  ['fashion-B088FZ78SB', 'Do they reduce eye strain?', 'answerable'],
  ['fashion-B088FZ78SB', 'Do they fit over prescription glasses?', 'answerable'],
  ['fashion-B01N9QS2I9', 'Do they actually help with color blindness?', 'answerable'],
  ['fashion-B01N9QS2I9', 'Can you wear them for driving at night?', 'answerable'],
  ['fashion-B0777PFY9C', 'Are they easy to install?', 'answerable'],
  ['fashion-B0777PFY9C', 'How long do the heels last?', 'absent'],
  ['health_personal_care-B0C1GMFYQG', 'What does it taste like?', 'answerable'],
  ['health_personal_care-B0C1GMFYQG', 'Does it cause side effects?', 'answerable'],
  ['health_personal_care-B099F3JVXD', 'Did it help with gum pain?', 'answerable'],
  ['health_personal_care-B099F3JVXD', 'Is it vegan?', 'absent'],
  ['health_personal_care-B07KF3LQFM', 'Does it mix well in water?', 'answerable'],
  ['health_personal_care-B07KF3LQFM', 'Does it help with leg cramps?', 'answerable'],
];

async function main() {
  const out = process.argv[2] ?? 'effort-comparison.json';
  const efforts = (process.argv[3] ?? 'low,medium').split(',');
  const runs = [];
  for (const effort of efforts) {
    process.env.LLM_REASONING_EFFORT = effort;
    for (const [id, question, expect] of QUESTIONS) {
      const t0 = Date.now();
      try {
        const r = await answerQuestion(id, question, 'web');
        runs.push({
          effort, id, question, expect, ms: Date.now() - t0,
          answer: r.answer,
          cited: r.cited_reviews,
          usage: r.usage,
        });
      } catch (e) {
        // Keep only a failure category: raw provider errors can include account
        // details. answerQuestion wraps provider errors without their status, so
        // fall back to the HTTP code at the start of the wrapped message.
        const err = e as { status?: number; message?: string };
        const status = err.status ?? Number(/failed: (\d{3})\b/.exec(err.message ?? '')?.[1]);
        runs.push({ effort, id, question, expect, ms: Date.now() - t0, error: status ? `HTTP ${status}` : 'request failed' });
      }
      console.error(`${effort} ${id} ${question} (${Date.now() - t0} ms)`);
    }
  }
  fs.writeFileSync(out, JSON.stringify(runs, null, 2));
  console.error(`Wrote ${runs.length} runs to ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
