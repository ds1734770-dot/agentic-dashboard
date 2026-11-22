// A fake agent that needs no API key. It answers each broker "role" with a
// plausible canned reply so you can watch the whole co-work flow end to end.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function mockAgent() {
  async function run({ prompt, meta = {} }) {
    const say = (t) => meta.onTerm?.(`${t}\n`);
    say(`(demo) ${meta.role}…`);
    await sleep(400 + Math.random() * 600);

    switch (meta.role) {
      case 'plan': {
        // Put "[[ask]]" in your task to see the broker pause and ask you a question.
        if (prompt.includes('[[ask]]') && !meta.hasHumanAnswer) {
          return JSON.stringify({ needs_human: 'Which audience is this for?', subtasks: [] });
        }
        // Put "[[direct]]" in a follow-up to see the broker answer without calling any worker.
        if (prompt.includes('[[direct]]')) {
          return JSON.stringify({ needs_human: null, direct_answer: 'Happy to help. (demo reply from the broker, no workers needed)', subtasks: [] });
        }
        const labels = ['Research', 'Draft', 'Review', 'Polish'];
        const subtasks = meta.workers.map((agent, i) => ({
          id: `s${i + 1}`,
          title: `${labels[i % labels.length]} (part ${i + 1})`,
          agent,
          instructions: `Do the "${labels[i % labels.length].toLowerCase()}" part of the task.`,
          doneWhen: 'A clear written section that moves the task forward.',
          dependsOn: [],
        }));
        return JSON.stringify({ needs_human: null, approach: 'Demo: one part per agent, each reviewed by another agent.', subtasks });
      }

      case 'work': {
        say(`⏺ Write(${meta.subtask.title.toLowerCase().replace(/\W+/g, '-')}.md)`);
        // Second worker asks the first one for info, to demo broker-mediated exchange.
        if (meta.workers.length > 1 && meta.subtaskIndex === 1 && !meta.hasInfo) {
          return `[[REQUEST_INFO from="${meta.workers[0]}"]]What are your key findings so far?[[/REQUEST_INFO]]`;
        }
        return [
          `# ${meta.subtask.title}`,
          '',
          `_(demo output produced by agent "${meta.agentId}")_`,
          '',
          `- Subtask: ${meta.subtask.instructions}`,
          meta.hasInfo ? '- Used information received through the broker.' : '- Worked independently.',
          '- Key point: this is where a real agent would put its actual work.',
        ].join('\n');
      }

      case 'review':
        return JSON.stringify({ approved: true, notes: 'Looks complete (demo review).' });

      case 'answer':
      case 'consult':
        return `Demo answer to: "${meta.question}" — the main finding is that the topic splits into research, drafting and review.`;

      case 'merge':
        return ['# Combined result (demo)', '', ...meta.parts.map((p) => `## ${p.title} — by ${p.agent}\n\n${p.text}`)].join('\n\n');

      default:
        return 'ok';
    }
  }
  run.streams = true;
  return run;
}
