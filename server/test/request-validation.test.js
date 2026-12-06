'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bodyParser = require('body-parser');

// A stub database: findOne fails, find records that it was reached and returns
// an empty cursor.
function serve(resource, state) {
  const app = express();
  app.use(bodyParser.json());
  app.use((req, res, next) => {
    req.db = { collection: () => ({
      findOne(query, callback) { callback(new Error('offline')); },
      find(query, callback) {
        state.findCalled = true;
        callback(null, { each(visit) { visit(null, null); } });
      },
    }) };
    next();
  });
  app.use('/', require(`../routes/${resource}`));
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function withServer(resource, fn) {
  const state = {};
  const server = await serve(resource, state);
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, state);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('games: a database failure on POST /:id is a 500, not a 400', () =>
  withServer('games', async (base) => {
    const response = await fetch(`${base}/g1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'n', owner: 'o', category: 'c' }),
    });
    assert.equal(response.status, 500);
    assert.match(await response.text(), /offline/);
  }));

test('games: missing parameters on POST /:id are still a 400', () =>
  withServer('games', async (base) => {
    const response = await fetch(`${base}/g1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'n' }),
    });
    assert.equal(response.status, 400);
    await response.text();
  }));

for (const resource of ['games', 'user']) {
  for (const q of ['5', '"abc"', '[1]', 'true']) {
    test(`${resource}: /list?q=${q} is refused before reaching the database`, () =>
      withServer(resource, async (base, state) => {
        const response = await fetch(`${base}/list?q=${encodeURIComponent(q)}`);
        assert.equal(response.status, 400);
        await response.text();
        assert.equal(state.findCalled, undefined);
      }));
  }

  for (const q of ['{"status":1}', 'null']) {
    test(`${resource}: /list?q=${q} is still accepted`, () =>
      withServer(resource, async (base, state) => {
        const response = await fetch(`${base}/list?q=${encodeURIComponent(q)}`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), []);
        assert.equal(state.findCalled, true);
      }));
  }
}

for (const [label, extra] of [
  ['owner as an object', { owner: { $gt: '' } }],
  ['category as an object', { category: { $ne: null } }],
  ['owner as a boolean', { owner: true }],
  ['description as an object', { description: { a: 1 } }],
  ['tags as a number', { tags: 3 }],
  ['tags with a non-string entry', { tags: ['a', { $set: 1 }] }],
]) {
  test(`games: POST /:id with ${label} is a 400`, () =>
    withServer('games', async (base) => {
      const response = await fetch(`${base}/g1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'n', owner: 'o', category: 'c', ...extra }),
      });
      assert.equal(response.status, 400);
      await response.text();
    }));
}

for (const [label, extra] of [
  ['numeric owner and category (as the Elgg frontend sends them)', { owner: 42, category: 3 }],
  ['a single tag as a string (Elgg metadata with one value)', { tags: 'puzzle' }],
  ['tags and description null', { tags: null, description: null }],
]) {
  test(`games: POST /:id accepts ${label}`, () =>
    withServer('games', async (base) => {
      const response = await fetch(`${base}/g1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'n', owner: 'o', category: 'c', ...extra }),
      });
      // the stub's findOne fails, so getting past validation means a 500
      assert.equal(response.status, 500);
      await response.text();
    }));
}

test('games: POST /:id with valid optional fields reaches the database', () =>
  withServer('games', async (base) => {
    const response = await fetch(`${base}/g1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'n', owner: 'o', category: 'c', description: 'd', tags: ['x'] }),
    });
    // the stub's findOne fails, so getting past validation means a 500
    assert.equal(response.status, 500);
    await response.text();
  }));

test('games: POST /:id stores a single string tag as a one-element array', async () => {
  const app = express();
  app.use(bodyParser.json());
  let update;
  app.use((req, res, next) => {
    req.db = { collection: () => ({
      findOne(query, callback) { callback(null, null); },
      updateOne(filter, doc, options, callback) { update = doc; callback(null, {}); },
    }) };
    next();
  });
  app.use('/', require('../routes/games'));
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/g1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'n', owner: 42, category: '3', tags: 'puzzle' }),
    });
    assert.equal(response.status, 200);
    await response.json();
    assert.deepEqual(update.$set.tags, ['puzzle']);
    assert.equal(update.$set.owner, 42);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('user: POST / creates the user with insertOne and answers with its _id', async () => {
  const app = express();
  app.use(bodyParser.json());
  let inserted;
  app.use((req, res, next) => {
    // Only the methods driver 4+ still has: no insert().
    req.db = { collection: () => ({
      findOne(query, callback) { callback(null, null); },
      insertOne(doc, callback) { doc._id = 'id-1'; inserted = doc; callback(null, { insertedId: doc._id }); },
    }) };
    next();
  });
  app.use('/', require('../routes/user'));
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'pepe', name: 'Pepe', extra: 'ignored' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body._id, 'id-1');
    assert.equal(body.login, 'pepe');
    assert.equal(body.status, 1);
    assert.equal(inserted.extra, undefined);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('user: DELETE /:id answers with the user as it is after the soft delete', async () => {
  const app = express();
  app.use(bodyParser.json());
  const id = '57546d42ff435e591d083d04';
  app.use((req, res, next) => {
    // findOneAndUpdate as driver 4+ has it: returnDocument picks the document,
    // returnOriginal is gone and, if passed, ignored - the original comes back.
    req.db = { collection: () => ({
      findOneAndUpdate(filter, update, options, callback) {
        const before = { _id: id, login: 'pepe', status: 1 };
        const after = Object.assign({}, before, update.$set);
        callback(null, { value: options.returnDocument === 'after' ? after : before });
      },
    }) };
    next();
  });
  app.use('/', require('../routes/user'));
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/${id}`, { method: 'DELETE' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

// containsCodeOperator() walks q recursively, so a filter nested a few thousand
// levels deep - about 10 KB of query string - overflowed the stack and the
// RangeError came back as a 500. MongoDB refuses anything past 100 levels, so
// that is where a filter stops being one.
// As a query string value: the brackets go unencoded, as a browser or fetch()
// sends them, which is what fits 5000 levels in the server's header limit.
function nested(levels) {
  // The top-level object is the first level; the arrays inside add the rest.
  return encodeURIComponent('{"a":') + '['.repeat(levels - 1) + ']'.repeat(levels - 1) + encodeURIComponent('}');
}

for (const resource of ['games', 'user']) {
  for (const levels of [101, 5000]) {
    test(`${resource}: /list with q nested ${levels} levels deep is a 400, not a 500`, () =>
      withServer(resource, async (base, state) => {
        const response = await fetch(`${base}/list?q=${nested(levels)}`);
        assert.equal(response.status, 400);
        assert.equal(await response.text(), 'Bad parameters');
        assert.equal(state.findCalled, undefined);
      }));
  }

  test(`${resource}: /list with q nested 100 levels deep is still accepted`, () =>
    withServer(resource, async (base, state) => {
      const response = await fetch(`${base}/list?q=${nested(100)}`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), []);
      assert.equal(state.findCalled, true);
    }));

  test(`${resource}: /list still finds $where hidden at the deepest allowed level`, () =>
    withServer(resource, async (base, state) => {
      const q = '{"$or":' + '['.repeat(98) + '{"$where":"1"}' + ']'.repeat(98) + '}';
      const response = await fetch(`${base}/list?q=${encodeURIComponent(q)}`);
      assert.equal(response.status, 400);
      await response.text();
      assert.equal(state.findCalled, undefined);
    }));
}
