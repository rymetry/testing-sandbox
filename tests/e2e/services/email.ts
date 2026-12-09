import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { setTimeout } from 'node:timers/promises';
import { defineService } from 'e2e';

export interface CapturedVerificationEmail {
  to: string;
  subject: string;
  code: string;
  text: string;
}

export const email = defineService({
  async *start({ signal }) {
    const messages: CapturedVerificationEmail[] = [];

    const server = createServer((request, response) => {
      void (async () => {
        if (request.method !== 'POST') {
          response.writeHead(405).end();
          return;
        }
        try {
          const payload = JSON.parse(await text(request)) as CapturedVerificationEmail;
          messages.push(payload);
          response.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify({ accepted: true }));
        } catch {
          response.writeHead(400).end();
        }
      })();
    });

    server.listen({ port: 0, host: '127.0.0.1', signal });
    await once(server, 'listening', { signal });

    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('The local email service has no TCP address.');
    }

    const received = (recipient: string) => messages.filter((item) => item.to === recipient);

    yield {
      url: `http://127.0.0.1:${address.port}/send`,
      createInbox: () => ({ address: `${randomUUID()}@example.test` }),
      received,
      waitForEmail: async (recipient: string) => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const latest = received(recipient).at(-1);
          if (latest !== undefined) return latest;
          await setTimeout(50);
        }
        throw new Error(`No verification email arrived for ${recipient}`);
      },
    };

    server.close();
    await once(server, 'close');
  },
});
