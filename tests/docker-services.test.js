// Tests for probes/docker-services/check.js. Run from the repository root:
//
//   node --test tests/*.test.js
//
// check.js is written for the agent sandbox (GraalJS, no modules), so it is loaded with `vm`
// and handed a fake `ctx` that answers the Docker API calls the check makes.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'probes', 'docker-services', 'check.js'), 'utf8')
const SOCK = '/var/run/docker.sock'

function isoSecondsAgo(seconds) {
  // Docker writes nanoseconds: 2026-12-19T17:10:33.200219382Z
  return new Date(Date.now() - seconds * 1000).toISOString().replace('Z', '219382Z')
}

// One container as the tests describe it; the fake Docker below turns it into the list row,
// the inspect answer and the stats answer.
function container(name, over) {
  const c = Object.assign({
    name: name,
    id: name + '-id-0123456789abcdef',
    state: 'running',
    status: 'Up 3 hours',
    image: 'img/' + name + ':1',
    labels: {},
    created: 1765000000,
    policy: 'unless-stopped',
    exitCode: 0,
    restartCount: 0,
    startedAt: isoSecondsAgo(3 * 3600),
    finishedAt: '0001-01-01T00:00:00Z',
    inspectFails: null // e.g. { status: 500 } or { status: 0, message: 'socket timeout' }
  }, over || {})
  return c
}

const STATS = JSON.stringify({
  cpu_stats: { cpu_usage: { total_usage: 2000 }, system_cpu_usage: 100000, online_cpus: 2 },
  precpu_stats: { cpu_usage: { total_usage: 1000 }, system_cpu_usage: 90000 },
  memory_stats: { usage: 300 * 1048576, limit: 1024 * 1048576, stats: { inactive_file: 100 * 1048576 } }
})

// Runs check.js against a fake Docker. Returns the check's result plus what it did to ctx.
function run(containers, params) {
  const calls = []
  const actions = []
  const logRefs = []
  const ctx = {
    params: Object.assign({ include_stopped: true }, params || {}),
    socket: {
      http: function (sock, uri) {
        calls.push(uri)
        assert.equal(sock, SOCK)
        if (uri.indexOf('/containers/json') === 0) {
          const all = uri.indexOf('all=true') !== -1
          const rows = containers
            .filter(function (c) { return all || c.state === 'running' || c.state === 'restarting' })
            .map(function (c) {
              return { Id: c.id, Names: ['/' + c.name], State: c.state, Status: c.status, Image: c.image, Labels: c.labels, Created: c.created }
            })
          return { ok: true, status: 200, body: JSON.stringify(rows), elapsed: 3 }
        }
        const m = /^\/containers\/([^/]+)\/(json|stats\?stream=false)$/.exec(uri)
        assert.ok(m, 'unexpected Docker call: ' + uri)
        const c = containers.filter(function (x) { return x.id === m[1] })[0]
        assert.ok(c, 'call for an unknown container: ' + uri)
        if (m[2] !== 'json') return { ok: true, status: 200, body: STATS, elapsed: 1 }
        if (c.inspectFails) {
          return { ok: false, status: c.inspectFails.status, message: c.inspectFails.message, body: '', elapsed: 1 }
        }
        return {
          ok: true, status: 200, elapsed: 1,
          body: JSON.stringify({
            Id: c.id,
            RestartCount: c.restartCount,
            State: {
              Status: c.state, Running: c.state === 'running' || c.state === 'restarting',
              Restarting: c.state === 'restarting', Dead: c.state === 'dead',
              ExitCode: c.exitCode, StartedAt: c.startedAt, FinishedAt: c.finishedAt
            },
            HostConfig: { RestartPolicy: { Name: c.policy, MaximumRetryCount: 0 } }
          })
        }
      }
    },
    action: { add: function (p) { actions.push(p) } },
    log: { ref: function (p, uri) { logRefs.push([p, uri]) } }
  }
  const sandbox = { ctx: ctx }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE + '\n;__result = check(ctx)', sandbox, { filename: 'check.js' })
  const result = JSON.parse(JSON.stringify(sandbox.__result))
  return { result: result, calls: calls, actions: actions, logRefs: logRefs }
}

function service(result, name) {
  const s = result.scriptResult.services.filter(function (x) { return x.name === name })[0]
  assert.ok(s, 'no node for container ' + name)
  return s
}

function stateProbe(result, name) {
  return service(result, name).probes.filter(function (p) { return p.name === 'State' })[0]
}

// A container that must read red everywhere: its State child (which gives the node its
// state), its stream value, and the probe itself.
function assertDown(out, name, messagePattern) {
  const p = stateProbe(out.result, name)
  assert.equal(p.status, 'ERROR', 'State of ' + name)
  assert.match(p.message, messagePattern)
  assert.equal(out.result.streamValues[name + '/state'].state, 'ERROR', 'stream value of ' + name)
  assert.equal(out.result.state, 'ERROR', 'probe state')
}

const HEALTHY = function () { return container('web') }

// ---- containers Docker is supposed to keep up, and that are not up -------------------------

test('a restarting container is ERROR and says why', function () {
  const out = run([HEALTHY(), container('postgres', {
    state: 'restarting', status: 'Restarting (1) 9 seconds ago', policy: 'always', exitCode: 1, restartCount: 12390
  })])
  assertDown(out, 'postgres', /^restarting \(restart policy always\), exit code 1, 12390 restarts$/)
  assert.equal(out.result.streamValues['postgres/state'].value, 'restarting')
})

test('a dead container is ERROR', function () {
  const out = run([HEALTHY(), container('db', { state: 'dead', status: 'Dead', policy: 'no', exitCode: 137 })])
  assertDown(out, 'db', /^dead \(restart policy no\), exit code 137$/)
})

test('an exited container with restart policy always is ERROR', function () {
  const out = run([HEALTHY(), container('api', {
    state: 'exited', status: 'Exited (137) 20 seconds ago', policy: 'always', exitCode: 137,
    finishedAt: '2026-09-13T22:44:31.123456789Z'
  })])
  assertDown(out, 'api', /^exited \(restart policy always\), exit code 137, since 2026-09-13 22:44 UTC$/)
})

test('an exited container with restart policy unless-stopped is ERROR', function () {
  const out = run([HEALTHY(), container('api', {
    state: 'exited', status: 'Exited (143) 3 months ago', policy: 'unless-stopped', exitCode: 143
  })])
  assertDown(out, 'api', /^exited \(restart policy unless-stopped\), exit code 143$/)
})

test('an exited container with restart policy on-failure and a non-zero exit code is ERROR', function () {
  const out = run([HEALTHY(), container('job', {
    state: 'exited', status: 'Exited (2) 21 seconds ago', policy: 'on-failure', exitCode: 2, restartCount: 2
  })])
  assertDown(out, 'job', /^exited \(restart policy on-failure\), exit code 2, 2 restarts$/)
})

test('a compose container that is down is red at its stack/service stream path', function () {
  const out = run([container('shop-db-1', {
    state: 'restarting', status: 'Restarting (1) 2 seconds ago', policy: 'always', exitCode: 1, restartCount: 4,
    labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'db' }
  })])
  assert.equal(out.result.streamValues['shop/db/state'].state, 'ERROR')
  assert.equal(stateProbe(out.result, 'shop-db-1').status, 'ERROR')
})

// ---- containers nothing is supposed to keep up: stopped_state decides, as before -----------

test('an exited container with restart policy on-failure and exit code 0 stays quiet', function () {
  const out = run([HEALTHY(), container('migrate', {
    state: 'exited', status: 'Exited (0) 21 seconds ago', policy: 'on-failure', exitCode: 0
  })])
  const p = stateProbe(out.result, 'migrate')
  assert.equal(p.status, 'OK')
  assert.equal(p.message, 'Exited (0) 21 seconds ago')
  assert.equal(out.result.streamValues['migrate/state'].state, 'OK')
  assert.equal(out.result.state, 'OK')
})

const STOPPED_ON_PURPOSE = function () {
  return container('sad_shtern', { state: 'exited', status: 'Exited (5) 4 years ago', policy: 'no', exitCode: 5 })
}

test('an exited container with restart policy no is OK with the default stopped_state', function () {
  const out = run([HEALTHY(), STOPPED_ON_PURPOSE()])
  assert.equal(stateProbe(out.result, 'sad_shtern').status, 'OK')
  assert.equal(stateProbe(out.result, 'sad_shtern').message, 'Exited (5) 4 years ago')
  assert.equal(out.result.streamValues['sad_shtern/state'].state, 'OK')
  assert.equal(out.result.streamValues.stopped.state, 'OK')
  assert.equal(out.result.state, 'OK')
})

test('an exited container with restart policy no is OK with stopped_state ignore', function () {
  const out = run([HEALTHY(), STOPPED_ON_PURPOSE()], { stopped_state: 'ignore' })
  assert.equal(stateProbe(out.result, 'sad_shtern').status, 'OK')
  assert.equal(out.result.state, 'OK')
})

test('an exited container with restart policy no is WARNING with stopped_state warning', function () {
  const out = run([HEALTHY(), STOPPED_ON_PURPOSE()], { stopped_state: 'warning' })
  assert.equal(stateProbe(out.result, 'sad_shtern').status, 'WARNING')
  assert.equal(out.result.streamValues['sad_shtern/state'].state, 'WARNING')
  assert.equal(out.result.streamValues.stopped.state, 'WARNING')
  assert.equal(out.result.state, 'WARNING')
})

test('an exited container with restart policy no is ERROR with stopped_state error', function () {
  const out = run([HEALTHY(), STOPPED_ON_PURPOSE()], { stopped_state: 'error' })
  assert.equal(stateProbe(out.result, 'sad_shtern').status, 'ERROR')
  assert.equal(out.result.streamValues['sad_shtern/state'].state, 'ERROR')
  assert.equal(out.result.state, 'ERROR')
})

test('a container that was created and never started stays quiet, whatever its restart policy', function () {
  const out = run([HEALTHY(), container('fresh', { state: 'created', status: 'Created', policy: 'always' })])
  assert.equal(stateProbe(out.result, 'fresh').status, 'OK')
  assert.equal(out.result.streamValues.down.value, '0')
  assert.equal(out.result.state, 'OK')
})

test('a container that is being removed stays quiet', function () {
  const out = run([HEALTHY(), container('old', { state: 'removing', status: 'Removal In Progress', policy: 'always' })])
  assert.equal(stateProbe(out.result, 'old').status, 'OK')
  assert.equal(out.result.state, 'OK')
})

test('an empty restart policy name, as older Docker writes it, reads as no', function () {
  const out = run([HEALTHY(), container('once', { state: 'exited', status: 'Exited (1) 2 days ago', policy: '', exitCode: 1 })])
  assert.equal(stateProbe(out.result, 'once').status, 'OK')
  assert.equal(stateProbe(out.result, 'once').message, 'Exited (1) 2 days ago')
  const dead = run([container('gone', { state: 'dead', status: 'Dead', policy: '', exitCode: 1 })])
  assert.equal(stateProbe(dead.result, 'gone').message, 'dead (restart policy no), exit code 1')
})

test('a paused container with restart policy always is ERROR, without an exit code', function () {
  const out = run([container('api', { state: 'paused', status: 'Up 2 hours (Paused)', policy: 'always', exitCode: 0 })])
  assertDown(out, 'api', /^paused \(restart policy always\)$/)
})

test('a container that should be up outranks a stopped_state of warning', function () {
  const out = run([STOPPED_ON_PURPOSE(), container('api', {
    state: 'exited', status: 'Exited (1) 2 minutes ago', policy: 'always', exitCode: 1
  })], { stopped_state: 'warning' })
  assert.equal(stateProbe(out.result, 'api').status, 'ERROR')
  assert.equal(stateProbe(out.result, 'sad_shtern').status, 'WARNING')
  assert.equal(out.result.state, 'ERROR')
})

// ---- when the restart policy cannot be read: never a guessed OK -----------------------------

test('an exited container whose inspect fails is WARNING and says the restart policy could not be read', function () {
  const out = run([HEALTHY(), container('api', {
    state: 'exited', status: 'Exited (1) 2 minutes ago', inspectFails: { status: 500 }
  })])
  const p = stateProbe(out.result, 'api')
  assert.equal(p.status, 'WARNING')
  assert.match(p.message, /^exited, its restart policy could not be read \(HTTP 500\)$/)
  assert.equal(out.result.streamValues['api/state'].state, 'WARNING')
  assert.equal(out.result.state, 'WARNING')
  assert.match(out.result.message, /could not be inspected: api/)
})

test('an inspect failure carries the socket error when there is one', function () {
  const out = run([container('api', {
    state: 'exited', status: 'Exited (1) 2 minutes ago', inspectFails: { status: 0, message: 'socket timeout' }
  })])
  assert.match(stateProbe(out.result, 'api').message, /could not be read \(socket timeout\)$/)
})

test('an exited container whose inspect fails is ERROR when stopped_state is error', function () {
  const out = run([container('api', {
    state: 'exited', status: 'Exited (1) 2 minutes ago', inspectFails: { status: 500 }
  })], { stopped_state: 'error' })
  assert.equal(stateProbe(out.result, 'api').status, 'ERROR')
  assert.match(stateProbe(out.result, 'api').message, /restart policy could not be read/)
})

test('a restarting container whose inspect fails is still ERROR', function () {
  const out = run([container('postgres', {
    state: 'restarting', status: 'Restarting (1) 9 seconds ago', inspectFails: { status: 500 }
  })])
  assertDown(out, 'postgres', /^restarting, its restart policy could not be read \(HTTP 500\)$/)
})

test('a running container whose inspect fails is WARNING, not a guessed OK', function () {
  const out = run([container('web', { inspectFails: { status: 500 } })])
  const p = stateProbe(out.result, 'web')
  assert.equal(p.status, 'WARNING')
  assert.match(p.message, /^Up 3 hours, its restart count could not be read \(HTTP 500\)$/)
  assert.equal(out.result.state, 'WARNING')
})

// ---- a container that is gone by the time it is inspected ----------------------------------
// The list and the inspect are two calls. A short-lived container (docker run --rm, a job) can
// be removed between them: Docker then answers the inspect with 404. That is not a container
// whose policy could not be read, it is a container that no longer exists.

test('a running container removed between the list and its inspect (404) is left out', function () {
  const out = run([HEALTHY(), container('job', { inspectFails: { status: 404 } })])
  assert.equal(out.result.state, 'OK')
  assert.equal(out.result.message, '1 running')
  assert.deepEqual(out.result.scriptResult.services.map(function (s) { return s.name }), ['web'])
  assert.equal(out.result.streamValues['job/state'], undefined)
  assert.equal(out.result.streamValues.containers.value, '1')
  assert.deepEqual(out.calls.filter(function (u) { return u.indexOf('job-id') !== -1 && u.indexOf('stats') !== -1 }), [])
})

test('a stopped container removed between the list and its inspect (404) is left out', function () {
  const out = run([HEALTHY(), container('job', {
    state: 'exited', status: 'Exited (0) 1 second ago', inspectFails: { status: 404 }
  })])
  assert.equal(out.result.state, 'OK')
  assert.equal(out.result.message, '1 running')
  assert.equal(out.result.streamValues.stopped.value, '0')
  assert.deepEqual(out.actions.filter(function (a) { return a.indexOf('job') === 0 }), [])
})

// ---- a running container that Docker restarted moments ago ---------------------------------

test('a running container Docker restarted 12 seconds ago is WARNING', function () {
  const out = run([container('worker', { status: 'Up 12 seconds', restartCount: 3, startedAt: isoSecondsAgo(12) })])
  const p = stateProbe(out.result, 'worker')
  assert.equal(p.status, 'WARNING')
  assert.match(p.message, /^restarted by Docker 1[2-5] s ago \(restart 3\)$/)
  assert.equal(out.result.streamValues['worker/state'].state, 'WARNING')
  assert.equal(out.result.streamValues['worker/state'].value, 'running')
  assert.equal(out.result.state, 'WARNING')
  assert.match(out.result.message, /^1 restarted by Docker: worker; 1 running$/)
})

test('a running container Docker restarted 10 minutes ago is OK', function () {
  const out = run([container('worker', { status: 'Up 10 minutes', restartCount: 3, startedAt: isoSecondsAgo(600) })])
  assert.equal(stateProbe(out.result, 'worker').status, 'OK')
  assert.equal(stateProbe(out.result, 'worker').message, 'Up 10 minutes')
  assert.equal(out.result.state, 'OK')
})

test('a running container started 5 seconds ago by hand (restart count 0) is OK', function () {
  const out = run([container('worker', { status: 'Up 5 seconds', restartCount: 0, startedAt: isoSecondsAgo(5) })])
  assert.equal(stateProbe(out.result, 'worker').status, 'OK')
  assert.equal(out.result.state, 'OK')
})

test('a running container with restarts whose start time cannot be read is WARNING', function () {
  const out = run([container('worker', { status: 'Up 12 seconds', restartCount: 3, startedAt: 'not a time' })])
  const p = stateProbe(out.result, 'worker')
  assert.equal(p.status, 'WARNING')
  assert.equal(p.message, 'restarted by Docker (restart 3), its start time could not be read')
})

// ---- the probe's own message and counts ----------------------------------------------------

test('the top message names the containers that should be up first', function () {
  const out = run([
    container('web'),
    container('worker'),
    STOPPED_ON_PURPOSE(),
    container('postgres', { state: 'restarting', status: 'Restarting (1) 9 seconds ago', policy: 'always', exitCode: 1, restartCount: 7 }),
    container('api', { state: 'exited', status: 'Exited (143) 3 months ago', policy: 'unless-stopped', exitCode: 143 })
  ])
  assert.equal(out.result.message, '2 should be up and are not: api (exited), postgres (restarting); 2 running, 3 stopped (others: sad_shtern)')
})

test('one container down: the top message says "is not"', function () {
  const out = run([container('api', { state: 'exited', status: 'Exited (1) 1 minute ago', policy: 'always', exitCode: 1 })])
  assert.equal(out.result.message, '1 should be up and is not: api (exited); 0 running, 1 stopped')
})

test('more than 8 down: the top message names 8 and counts the rest', function () {
  const down = []
  for (let i = 0; i < 10; i++) {
    down.push(container('c' + i, { state: 'exited', status: 'Exited (1) 1 minute ago', policy: 'always', exitCode: 1 }))
  }
  const out = run(down)
  assert.equal(out.result.message,
    '10 should be up and are not: c0 (exited), c1 (exited), c2 (exited), c3 (exited), c4 (exited), c5 (exited), c6 (exited), c7 (exited), +2 more; 0 running, 10 stopped')
})

test('the stopped count stays every container that is not running, and down counts those that should be up', function () {
  const out = run([
    container('web'),
    STOPPED_ON_PURPOSE(),
    container('postgres', { state: 'restarting', status: 'Restarting (1) 9 seconds ago', policy: 'always', exitCode: 1 }),
    container('api', { state: 'exited', status: 'Exited (143) 3 months ago', policy: 'unless-stopped', exitCode: 143 })
  ])
  const sv = out.result.streamValues
  assert.deepEqual(sv.containers, { state: 'OK', value: '4' })
  assert.deepEqual(sv.running, { state: 'OK', value: '1' })
  assert.deepEqual(sv.stopped, { state: 'OK', value: '3' })
  assert.deepEqual(sv.down, { state: 'ERROR', value: '2' })
  assert.deepEqual(out.result.data.summary, { total: 4, running: 1, stopped: 3, down: 2 })
})

test('a container that is down can still be started from the board', function () {
  const out = run([container('api', { state: 'exited', status: 'Exited (1) 1 minute ago', policy: 'always', exitCode: 1 })])
  assert.deepEqual(out.actions, ['api/start'])
})

test('with include_stopped off, a container that should be up is still reported', function () {
  const out = run([
    container('web'),
    STOPPED_ON_PURPOSE(),
    container('api', { state: 'exited', status: 'Exited (1) 1 minute ago', policy: 'always', exitCode: 1 })
  ], { include_stopped: false })
  const names = out.result.scriptResult.services.map(function (s) { return s.name })
  assert.deepEqual(names, ['api', 'web'])
  assert.equal(stateProbe(out.result, 'api').status, 'ERROR')
  assert.equal(out.result.streamValues['sad_shtern/state'], undefined)
  assert.equal(out.result.state, 'ERROR')
})

// ---- what was true before and must stay true ------------------------------------------------

test('all containers running: OK, with the same nodes, values, actions and logs as before', function () {
  const out = run([
    container('web'),
    container('shop-db-1', { labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'db' } })
  ])
  const r = out.result
  assert.equal(r.state, 'OK')
  assert.equal(r.message, '2 running')
  assert.equal(r.responseMs, 3)
  assert.deepEqual(r.scriptResult.services, [
    { name: 'shop-db-1', probes: [
      { name: 'State', status: 'OK', message: 'Up 3 hours' },
      { name: 'CPU', status: 'OK', message: '20.0%' },
      { name: 'Memory', status: 'OK', message: '200 / 1024 MB (19.5%)' },
      { name: 'Image', status: 'OK', message: 'img/shop-db-1:1' }
    ] },
    { name: 'web', probes: [
      { name: 'State', status: 'OK', message: 'Up 3 hours' },
      { name: 'CPU', status: 'OK', message: '20.0%' },
      { name: 'Memory', status: 'OK', message: '200 / 1024 MB (19.5%)' },
      { name: 'Image', status: 'OK', message: 'img/web:1' }
    ] }
  ])
  assert.deepEqual(r.streamValues, {
    containers: { state: 'OK', value: '2' },
    running: { state: 'OK', value: '2' },
    stopped: { state: 'OK', value: '0' },
    down: { state: 'OK', value: '0' },
    'shop/db/state': { state: 'OK', value: 'running' },
    'shop/db/image': { state: 'OK', value: 'img/shop-db-1:1' },
    'shop/db/startedAt': { state: 'OK', value: '1765000000000' },
    'shop/db/cpu': { state: 'OK', value: '0.2000' },
    'shop/db/memory': { state: 'OK', value: '0.1953' },
    'shop/db/memory\\/used': { state: 'OK', value: '209715200' },
    'shop/db/memory\\/limit': { state: 'OK', value: '1073741824' },
    'web/state': { state: 'OK', value: 'running' },
    'web/image': { state: 'OK', value: 'img/web:1' },
    'web/startedAt': { state: 'OK', value: '1765000000000' },
    'web/cpu': { state: 'OK', value: '0.2000' },
    'web/memory': { state: 'OK', value: '0.1953' },
    'web/memory\\/used': { state: 'OK', value: '209715200' },
    'web/memory\\/limit': { state: 'OK', value: '1073741824' }
  })
  assert.deepEqual(out.actions, ['shop/db/restart', 'shop/db/stop', 'web/restart', 'web/stop'])
  assert.deepEqual(out.logRefs, [['shop/db', 'docker://shop-db-1'], ['web', 'docker://web']])
})

test('one container stopped on purpose: the message is the one from before', function () {
  const out = run([HEALTHY(), STOPPED_ON_PURPOSE()])
  assert.equal(out.result.message, '1 running, 1 stopped (sad_shtern)')
})

test('a Docker API that does not answer is ERROR', function () {
  const ctx = {
    params: {},
    socket: { http: function () { return { ok: false, status: 0, message: 'no such socket' } } },
    action: { add: function () {} },
    log: { ref: function () {} }
  }
  const sandbox = { ctx: ctx }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE + '\n;__result = check(ctx)', sandbox)
  assert.equal(sandbox.__result.state, 'ERROR')
  assert.equal(sandbox.__result.message, 'Docker API error: no such socket')
})
