import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMatchEmailTemplateParams,
  createMatchEmailNotifier,
  EMAILJS_CONFIG,
  formatMatchEmailMessage,
  type StorageLike,
  verifyMatchPayload,
} from './matchEmailNotifier';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

const VALID_PUZZLE_10 = {
  address: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
  privateKeyHex: '0000000000000000000000000000000000000000000000000000000000000202',
  wifCompressed: 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFUBTL67V6dE',
  label: '#10 · Puzzle 10',
};

test('formatMatchEmailMessage matches exact requested multi-line format', () => {
  const msg = formatMatchEmailMessage(VALID_PUZZLE_10);
  assert.equal(
    msg,
    [
      'Address',
      '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
      'Private Key (Hex)',
      '0000000000000000000000000000000000000000000000000000000000000202',
      'WIF (Compressed)',
      'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFUBTL67V6dE',
    ].join('\n')
  );
});

test('verifyMatchPayload accepts valid match and normalizes short hex', () => {
  const verified = verifyMatchPayload({
    ...VALID_PUZZLE_10,
    privateKeyHex: '202',
  });
  assert.ok(verified);
  assert.equal(verified.privateKeyHex, VALID_PUZZLE_10.privateKeyHex);
  assert.equal(verified.address, VALID_PUZZLE_10.address);
  assert.equal(verified.wifCompressed, VALID_PUZZLE_10.wifCompressed);
});

test('verifyMatchPayload rejects mismatched address, key, or WIF', () => {
  assert.equal(
    verifyMatchPayload({
      ...VALID_PUZZLE_10,
      privateKeyHex: '0000000000000000000000000000000000000000000000000000000000000203',
    }),
    null
  );
  assert.equal(
    verifyMatchPayload({
      ...VALID_PUZZLE_10,
      wifCompressed: 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFUBTL67V6dX',
    }),
    null
  );
  assert.equal(
    verifyMatchPayload({
      ...VALID_PUZZLE_10,
      address: '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH',
    }),
    null
  );
});

test('sends strictly once per verified match across duplicate triggers and app restarts', async () => {
  const storage = createMemoryStorage();
  const sentCalls: Array<{
    serviceId: string;
    templateId: string;
    params: Record<string, unknown>;
    publicKey: string;
  }> = [];

  const notifier1 = createMatchEmailNotifier({
    storage,
    isOnline: () => true,
    sender: async (serviceId, templateId, params, options) => {
      sentCalls.push({ serviceId, templateId, params, publicKey: options.publicKey });
      return { status: 200, text: 'OK' };
    },
  });

  const first = await notifier1.notifyVerifiedMatch(VALID_PUZZLE_10);
  const second = await notifier1.notifyVerifiedMatch(VALID_PUZZLE_10);

  // Simulate app restart with fresh notifier reading persisted storage
  const notifier2 = createMatchEmailNotifier({
    storage,
    isOnline: () => true,
    sender: async (serviceId, templateId, params, options) => {
      sentCalls.push({ serviceId, templateId, params, publicKey: options.publicKey });
      return { status: 200, text: 'OK' };
    },
  });
  const third = await notifier2.notifyVerifiedMatch(VALID_PUZZLE_10);

  assert.equal(first.status, 'sent');
  assert.equal(second.status, 'duplicate');
  assert.equal(third.status, 'duplicate');
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].serviceId, EMAILJS_CONFIG.serviceId);
  assert.equal(sentCalls[0].templateId, EMAILJS_CONFIG.templateId);
  assert.equal(sentCalls[0].publicKey, EMAILJS_CONFIG.publicKey);
  assert.equal(sentCalls[0].params.to_email, EMAILJS_CONFIG.recipient);
  assert.equal(sentCalls[0].params.message, formatMatchEmailMessage(VALID_PUZZLE_10));
});

test('queues unsent notification when offline and flushes when connectivity returns', async () => {
  const storage = createMemoryStorage();
  let online = false;
  let sendAttempts = 0;

  const notifier = createMatchEmailNotifier({
    storage,
    isOnline: () => online,
    sender: async () => {
      sendAttempts += 1;
      return { status: 200, text: 'OK' };
    },
  });

  const queued = await notifier.notifyVerifiedMatch(VALID_PUZZLE_10);
  assert.equal(queued.status, 'queued_offline');
  assert.equal(notifier.getPendingCount(), 1);
  assert.equal(sendAttempts, 0);

  // Still offline -> flush is a no-op
  const offlineFlush = await notifier.flushPendingQueue();
  assert.equal(offlineFlush, 0);
  assert.equal(notifier.getPendingCount(), 1);

  // Reconnect -> simulate fresh instance after restart to verify durable persistence
  online = true;
  const notifierAfterRestart = createMatchEmailNotifier({
    storage,
    isOnline: () => online,
    sender: async () => {
      sendAttempts += 1;
      return { status: 200, text: 'OK' };
    },
  });

  const sentCount = await notifierAfterRestart.flushPendingQueue();
  assert.equal(sentCount, 1);
  assert.equal(notifierAfterRestart.getPendingCount(), 0);
  assert.equal(sendAttempts, 1);
});

test('never throws when EmailJS send fails and retries cleanly on next flush', async () => {
  const storage = createMemoryStorage();
  let shouldFail = true;
  let attempts = 0;

  const notifier = createMatchEmailNotifier({
    storage,
    isOnline: () => true,
    sender: async () => {
      attempts += 1;
      if (shouldFail) {
        throw new Error('Network error');
      }
      return { status: 200, text: 'OK' };
    },
  });

  const res = await notifier.notifyVerifiedMatch(VALID_PUZZLE_10);
  assert.equal(res.status, 'queued_retry');
  assert.equal(notifier.getPendingCount(), 1);
  assert.equal(attempts, 1);

  shouldFail = false;
  const flushed = await notifier.flushPendingQueue();
  assert.equal(flushed, 1);
  assert.equal(notifier.getPendingCount(), 0);
  assert.equal(attempts, 2);
});

test('buildMatchEmailTemplateParams includes recipient and key details', () => {
  const params = buildMatchEmailTemplateParams(VALID_PUZZLE_10);
  assert.equal(params.to_email, 'ahmed.banharhara@gmail.com');
  assert.equal(params.address, VALID_PUZZLE_10.address);
  assert.equal(params.private_key_hex, VALID_PUZZLE_10.privateKeyHex);
  assert.equal(params.wif_compressed, VALID_PUZZLE_10.wifCompressed);
});

test('processes match queued immediately while an empty flush is in-flight', async () => {
  const storage = createMemoryStorage();
  let sendCount = 0;

  const notifier = createMatchEmailNotifier({
    storage,
    isOnline: () => true,
    sender: async () => {
      sendCount += 1;
      return { status: 200, text: 'OK' };
    },
  });

  const emptyFlushPromise = notifier.flushPendingQueue();
  const notifyPromise = notifier.notifyVerifiedMatch(VALID_PUZZLE_10);

  const [, notifyResult] = await Promise.all([emptyFlushPromise, notifyPromise]);
  assert.equal(notifyResult.status, 'sent');
  assert.equal(sendCount, 1);
  assert.equal(notifier.getPendingCount(), 0);
});
