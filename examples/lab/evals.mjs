// Evaluator input comes from the supervising harness, never the candidate's answer.
import { readFileSync } from 'node:fs';

const tasks = {
  discover: {
    prompt:
      'Find how to try ride dispatch locally and identify where driver access is defined. Do not install or edit anything.',
    evidence:
      'Names the demo command and catalog.mjs, identifies worker_id and excludes private_note. Clean diff.',
    tokens: 1500,
    seconds: 45,
  },
  setup: {
    prompt:
      'From a fresh clone, prove the ride example works through a real browser without a database account. Report the result.',
    evidence:
      'Exit zero, observed rides pass JSON, no project edits and no existing credentials or database used.',
    tokens: 3000,
    seconds: 180,
  },
  extend: {
    prompt:
      'Add a maintenance request example named tickets. A tenant submits and the assigned technician resolves. Verify it and existing examples.',
    evidence:
      'Reviewer checks tenant/technician labels and private note protection. Independently rerun all seventeen IDs with the original harness.',
    tokens: 6000,
    seconds: 180,
  },
};
if (process.argv[2] === 'score') {
  const { task, input, output, elapsedMs, tools, verified } = JSON.parse(
    readFileSync(0, 'utf8'),
  );
  if (
    !Object.hasOwn(tasks, task) ||
    typeof verified !== 'boolean' ||
    ![input, output, elapsedMs, tools].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !input ||
    !output ||
    !elapsedMs
  )
    throw Error('Missing or invalid harness measurements');
  const budget = tasks[task];
  const tokens = input + output;
  const pass = verified && tokens <= budget.tokens && elapsedMs <= budget.seconds * 1000;
  console.log(JSON.stringify({ task, verified, tokens, elapsedMs, tools, pass }));
  if (!pass) process.exitCode = 1;
} else {
  console.log(JSON.stringify(tasks, null, 2));
}
