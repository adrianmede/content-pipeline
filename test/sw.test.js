const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

test('the new worker takes over, clears only old app caches and leaves private requests on the network', async () => {
  const origin = 'https://example.invalid'
  const handlers = {}
  const events = []
  const self = {
    location: { origin },
    addEventListener(name, handler) { handlers[name] = handler },
    skipWaiting() { events.push('skip') },
    clients: { claim() { events.push('claim') } }
  }
  const cache = {
    addAll(requests) {
      assert.ok(requests.some(request => request.url.endsWith('apple-touch-icon.png')))
      for (const request of requests) {
        const url = new URL(request.url)
        assert.equal(request.cache, 'reload')
        assert.ok(fs.existsSync(path.join(__dirname, '../public', url.pathname)))
      }
      events.push('cached')
    },
    match: () => 'cached icon'
  }
  const caches = {
    open: async () => cache,
    keys: async () => ['content-pipeline-v3', 'content-pipeline-v4', 'another-app'],
    delete: name => events.push('delete ' + name)
  }
  class LocalRequest extends Request {
    constructor(url, options) { super(new URL(url, origin), options) }
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/sw.js'), 'utf8'), { self, URL, caches, Request: LocalRequest })
  let work
  const waitUntil = promise => { work = promise }
  handlers.install({ waitUntil })
  await work
  handlers.activate({ waitUntil })
  await work
  assert.deepEqual(events, ['cached', 'skip', 'delete content-pipeline-v3', 'claim'])
  for (const url of ['/', '/api/inbox', '/api/packages/demo/download', 'https://other.invalid/icon.svg']) {
    handlers.fetch({ request: new LocalRequest(url), respondWith: () => assert.fail(url) })
  }
  handlers.fetch({ request: new LocalRequest('/icon.svg'), respondWith: waitUntil })
  assert.equal(await work, 'cached icon')
})
