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
    inspectFails: null, // e.g. { status: 500 } or { status: 0, message: 'socket timeout' }
    // The CPU counters Docker has for the container now: nanoseconds used by it, by the host.
    cpuTotal: 2000,
    cpuSystem: 100000,
    cpus: 2,
    precpuFilled: false, // a daemon that fills precpu_stats in a one-shot answer too
    statsFails: null,    // as inspectFails
    statsBody: null      // an answer body to send as it is
  }, over || {})
  return c
}

// What Docker answers to a stats call. With stream=false alone it waits for a second sample and
// sends the one before as precpu_stats (here always 1000 ns of 10000 earlier: 20% of 2 CPUs).
// With one-shot=true it reads once: precpu_stats comes back zeroed, without system_cpu_usage.
function statsAnswer(c, oneShot) {
  if (c.statsBody !== null) return c.statsBody
  const filled = !oneShot || c.precpuFilled
  return JSON.stringify({
    cpu_stats: { cpu_usage: { total_usage: c.cpuTotal }, system_cpu_usage: c.cpuSystem, online_cpus: c.cpus },
    precpu_stats: filled
      ? { cpu_usage: { total_usage: c.cpuTotal - 1000 }, system_cpu_usage: c.cpuSystem - 10000 }
      : { cpu_usage: { total_usage: 0 } },
    memory_stats: { usage: 300 * 1048576, limit: 1024 * 1048576, stats: { inactive_file: 100 * 1048576 } },
    networks: { eth0: { rx_bytes: 1500, tx_bytes: 700 }, eth1: { rx_bytes: 500, tx_bytes: 300 } }
  })
}

// How long the fake Docker takes per call, in milliseconds. The check's clock moves by these.
const LIST_MS = 3
const INSPECT_MS = 1
const STATS_MS = 1000         // stream=false: Docker waits for its next sample
const ONE_SHOT_MS = 4

const STATE_VALUE_LIMIT = 65536

// ctx.state as an agent gives it to an assigned check: strings by key, kept from run to run.
// `refuse` makes every set throw with that message, as the agent does past a limit.
function fakeState(initial) {
  const values = Object.assign({}, initial || {})
  const state = {
    values: values,
    refuse: null,
    api: {
      get: function (key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null },
      set: function (key, value) {
        if (state.refuse) throw new Error(state.refuse)
        if (typeof value !== 'string') throw new Error('ctx.state.set: the value for \'' + key + '\' is not a string')
        if (value.length > STATE_VALUE_LIMIT) {
          throw new Error('ctx.state.set: the value for \'' + key + '\' has ' + value.length + ' characters, the limit is ' + STATE_VALUE_LIMIT)
        }
        values[key] = value
      },
      remove: function (key) { delete values[key] }
    }
  }
  return state
}

// Runs check.js against a fake Docker. Returns the check's result plus what it did to ctx.
// Without `state` the ctx has no ctx.state, as on an agent older than ST-65.
function run(containers, params, state) {
  const calls = []
  const actions = []
  const logRefs = []
  // The check's clock: it stands still except while Docker answers.
  const startedMs = Date.now()
  let passedMs = 0
  class CheckDate extends Date {
    static now() { return startedMs + passedMs }
  }
  function answer(ms, res) {
    passedMs += ms
    return Object.assign({ elapsed: ms }, res)
  }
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
          return answer(LIST_MS, { ok: true, status: 200, body: JSON.stringify(rows) })
        }
        const m = /^\/containers\/([^/]+)\/(json|stats\?stream=false|stats\?stream=false&one-shot=true)$/.exec(uri)
        assert.ok(m, 'unexpected Docker call: ' + uri)
        const c = containers.filter(function (x) { return x.id === m[1] })[0]
        assert.ok(c, 'call for an unknown container: ' + uri)
        if (m[2] !== 'json') {
          const oneShot = m[2].indexOf('one-shot=true') !== -1
          const ms = oneShot ? ONE_SHOT_MS : STATS_MS
          if (c.statsFails) {
            return answer(ms, { ok: false, status: c.statsFails.status, message: c.statsFails.message, body: '' })
          }
          return answer(ms, { ok: true, status: 200, body: statsAnswer(c, oneShot) })
        }
        if (c.inspectFails) {
          return answer(INSPECT_MS, { ok: false, status: c.inspectFails.status, message: c.inspectFails.message, body: '' })
        }
        return answer(INSPECT_MS, {
          ok: true, status: 200,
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
        })
      }
    },
    action: { add: function (p) { actions.push(p) } },
    log: { ref: function (p, uri) { logRefs.push([p, uri]) } }
  }
  if (state) ctx.state = state.api
  const sandbox = { ctx: ctx, Date: CheckDate }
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
  assert.equal(r.responseMs, LIST_MS + 2 * INSPECT_MS + 2 * STATS_MS)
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

// ---- one reading per run: one-shot stats, CPU against the reading of the run before ---------
// An agent that has ctx.state (ST-65) lets the check keep each container's CPU counters. The
// check then asks Docker for one reading per container (one-shot=true, a few milliseconds) and
// works out CPU from what it kept; it no longer waits a second or two per container.

function row(result, name, rowName) {
  return service(result, name).probes.filter(function (p) { return p.name === rowName })[0]
}

function statsCalls(out) {
  return out.calls.filter(function (u) { return u.indexOf('/stats') !== -1 })
}

function entry(result, name) {
  return result.data.containers.filter(function (c) { return c.name === name })[0]
}

// The readings the check kept: container id -> what it stored for it.
function keptReadings(state) {
  const keys = Object.keys(state.values)
  assert.equal(keys.length, 1, 'the readings are kept under 1 key, found: ' + keys.join(', '))
  assert.equal(typeof state.values[keys[0]], 'string')
  return JSON.parse(state.values[keys[0]])
}

const COMPOSE_DB = { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'db' }

test('with ctx.state: one one-shot stats call per running container, and none that waits for a second sample', function () {
  const out = run([
    container('web'),
    container('shop-db-1', { labels: COMPOSE_DB }),
    STOPPED_ON_PURPOSE()
  ], {}, fakeState())
  assert.deepEqual(statsCalls(out), [
    '/containers/shop-db-1-id-0123456789abcdef/stats?stream=false&one-shot=true',
    '/containers/web-id-0123456789abcdef/stats?stream=false&one-shot=true'
  ])
})

test('with ctx.state, first run: no CPU anywhere, memory and network as ever', function () {
  const out = run([container('web')], {}, fakeState())
  const r = out.result
  assert.equal(r.state, 'OK')
  assert.equal(r.message, '1 running')
  assert.deepEqual(service(r, 'web').probes, [
    { name: 'State', status: 'OK', message: 'Up 3 hours' },
    { name: 'Memory', status: 'OK', message: '200 / 1024 MB (19.5%)' },
    { name: 'Image', status: 'OK', message: 'img/web:1' }
  ])
  assert.equal(r.streamValues['web/cpu'], undefined)
  assert.deepEqual(r.streamValues['web/memory'], { state: 'OK', value: '0.1953' })
  assert.deepEqual(r.streamValues['web/memory\\/used'], { state: 'OK', value: '209715200' })
  assert.deepEqual(r.streamValues['web/memory\\/limit'], { state: 'OK', value: '1073741824' })
  const e = entry(r, 'web')
  assert.equal('cpuPercent' in e, false)
  assert.equal(e.memoryPercent, 19.5)
  assert.equal(e.networkRx, 2000)
  assert.equal(e.networkTx, 1000)
})

test('with ctx.state, first run: the readings of the running containers are kept, as 1 string under 1 key', function () {
  const state = fakeState()
  run([container('web'), container('shop-db-1', { labels: COMPOSE_DB }), STOPPED_ON_PURPOSE()], {}, state)
  assert.deepEqual(Object.keys(keptReadings(state)).sort(), ['shop-db-1-id-0123456789abcdef', 'web-id-0123456789abcdef'])
})

test('with ctx.state, second run: CPU is the difference to the kept reading', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000, cpus: 2 })], {}, state)
  // 3000 ns used by the container while the host counted 12000 ns per CPU, on 2 CPUs:
  // 3000 / 12000 * 2 = 0.5 of a core.
  const out = run([container('web', { cpuTotal: 5000, cpuSystem: 112000, cpus: 2 })], {}, state)
  const r = out.result
  assert.deepEqual(service(r, 'web').probes, [
    { name: 'State', status: 'OK', message: 'Up 3 hours' },
    { name: 'CPU', status: 'OK', message: '50.0%' },
    { name: 'Memory', status: 'OK', message: '200 / 1024 MB (19.5%)' },
    { name: 'Image', status: 'OK', message: 'img/web:1' }
  ])
  assert.deepEqual(r.streamValues['web/cpu'], { state: 'OK', value: '0.5000' })
  assert.equal(entry(r, 'web').cpuPercent, 50)
  assert.equal(r.state, 'OK')
  assert.equal(r.message, '1 running')
})

test('with ctx.state, third run: CPU is measured against the second run, not the first', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  run([container('web', { cpuTotal: 5000, cpuSystem: 112000 })], {}, state)
  // 1000 / 8000 * 2 = 0.25
  const out = run([container('web', { cpuTotal: 6000, cpuSystem: 120000 })], {}, state)
  assert.deepEqual(out.result.streamValues['web/cpu'], { state: 'OK', value: '0.2500' })
})

test('with ctx.state: a compose container gets its CPU at its stack/service path', function () {
  const state = fakeState()
  run([container('shop-db-1', { labels: COMPOSE_DB, cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  const out = run([container('shop-db-1', { labels: COMPOSE_DB, cpuTotal: 2600, cpuSystem: 112000 })], {}, state)
  assert.deepEqual(out.result.streamValues['shop/db/cpu'], { state: 'OK', value: '0.1000' })
})

test('with ctx.state: precpu_stats in the answer is never used, on the first run or later', function () {
  // A daemon that fills precpu_stats in a one-shot answer: taken as it is, it would read 20%.
  const state = fakeState()
  const first = run([container('web', { precpuFilled: true, cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  assert.equal(first.result.streamValues['web/cpu'], undefined)
  assert.equal(row(first.result, 'web', 'CPU'), undefined)
  const second = run([container('web', { precpuFilled: true, cpuTotal: 5000, cpuSystem: 112000 })], {}, state)
  assert.deepEqual(second.result.streamValues['web/cpu'], { state: 'OK', value: '0.5000' })
})

test('with ctx.state: a container whose CPU counter went back (it restarted) has no CPU in that run', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 5000, cpuSystem: 100000 })], {}, state)
  const out = run([container('web', { cpuTotal: 300, cpuSystem: 112000 })], {}, state)
  const r = out.result
  assert.equal(r.streamValues['web/cpu'], undefined)
  assert.equal(row(r, 'web', 'CPU'), undefined)
  assert.equal('cpuPercent' in entry(r, 'web'), false)
  assert.deepEqual(r.streamValues['web/memory'], { state: 'OK', value: '0.1953' })
  assert.equal(r.state, 'OK')
  // ...and the run after measures against the reading taken after the restart: 600 / 12000 * 2
  const next = run([container('web', { cpuTotal: 900, cpuSystem: 124000 })], {}, state)
  assert.deepEqual(next.result.streamValues['web/cpu'], { state: 'OK', value: '0.1000' })
})

test('with ctx.state: a container with a new id has no CPU in its first run, and the old id is no longer kept', function () {
  const state = fakeState()
  run([container('web', { id: 'old-web-id', cpuTotal: 2000, cpuSystem: 100000 }), container('api')], {}, state)
  const out = run([container('web', { id: 'new-web-id', cpuTotal: 5000, cpuSystem: 112000 }),
    container('api', { cpuTotal: 5000, cpuSystem: 112000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
  assert.equal(row(out.result, 'web', 'CPU'), undefined)
  assert.deepEqual(out.result.streamValues['api/cpu'], { state: 'OK', value: '0.5000' })
  assert.deepEqual(Object.keys(keptReadings(state)).sort(), ['api-id-0123456789abcdef', 'new-web-id'])
})

test('with ctx.state: a container that stopped is no longer kept', function () {
  const state = fakeState()
  run([container('web'), container('api')], {}, state)
  run([container('web'), container('api', { state: 'exited', status: 'Exited (0) 2 seconds ago', policy: 'no' })], {}, state)
  assert.deepEqual(Object.keys(keptReadings(state)), ['web-id-0123456789abcdef'])
})

test('with ctx.state: a host counter that did not move gives no CPU, not a 0 and not a division by 0', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  const out = run([container('web', { cpuTotal: 5000, cpuSystem: 100000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
  assert.equal(row(out.result, 'web', 'CPU'), undefined)
  assert.equal('cpuPercent' in entry(out.result, 'web'), false)
})

test('with ctx.state: a host counter that went back gives no CPU', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  const out = run([container('web', { cpuTotal: 5000, cpuSystem: 4000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
})

test('with ctx.state: a container that used no CPU between two runs reads 0, as it does today', function () {
  // Measured, and the answer is none: that is a value, not a missing one.
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  const out = run([container('web', { cpuTotal: 2000, cpuSystem: 112000 })], {}, state)
  assert.deepEqual(out.result.streamValues['web/cpu'], { state: 'OK', value: '0.0000' })
  assert.deepEqual(row(out.result, 'web', 'CPU'), { name: 'CPU', status: 'OK', message: '0.0%' })
  assert.equal(entry(out.result, 'web').cpuPercent, 0)
})

test('with ctx.state: an answer without CPU counters gives no CPU and keeps no reading for that container', function () {
  const noCpu = JSON.stringify({ cpu_stats: {}, precpu_stats: {}, memory_stats: { usage: 300 * 1048576, limit: 1024 * 1048576, stats: { inactive_file: 100 * 1048576 } } })
  const state = fakeState()
  run([container('web', { statsBody: noCpu }), container('api')], {}, state)
  const out = run([container('web', { statsBody: noCpu }), container('api', { cpuTotal: 5000, cpuSystem: 112000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
  assert.deepEqual(out.result.streamValues['web/memory'], { state: 'OK', value: '0.1953' })
  assert.deepEqual(out.result.streamValues['api/cpu'], { state: 'OK', value: '0.5000' })
  assert.deepEqual(Object.keys(keptReadings(state)), ['api-id-0123456789abcdef'])
})

// ---- ctx.state that refuses, or holds something unreadable -----------------------------------

const REFUSAL = "ctx.state.set: the value for 'cpu' has 70000 characters, the limit is 65536"

test('readings that cannot be kept: every container is still reported, and the message says why CPU is missing', function () {
  const state = fakeState()
  state.refuse = REFUSAL
  const out = run([
    container('web'),
    container('api', { state: 'exited', status: 'Exited (1) 1 minute ago', policy: 'always', exitCode: 1 })
  ], {}, state)
  const r = out.result
  assert.equal(stateProbe(r, 'web').status, 'OK')
  assert.equal(stateProbe(r, 'api').status, 'ERROR')
  assert.deepEqual(r.streamValues['web/memory'], { state: 'OK', value: '0.1953' })
  assert.equal(r.state, 'ERROR')
  assert.equal(r.message, '1 should be up and is not: api (exited); ' +
    'the CPU readings could not be kept for the next run, so it will have no CPU (' + REFUSAL + '); 1 running, 1 stopped')
})

test('readings that cannot be kept make an otherwise green check WARNING', function () {
  const state = fakeState()
  state.refuse = REFUSAL
  const out = run([container('web')], {}, state)
  assert.equal(out.result.state, 'WARNING')
  assert.equal(stateProbe(out.result, 'web').status, 'OK')
  assert.equal(out.result.streamValues['web/state'].state, 'OK')
})

test('readings that cannot be kept: the older ones are taken away, so no later run measures against them', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  state.refuse = REFUSAL
  run([container('web', { cpuTotal: 5000, cpuSystem: 112000 })], {}, state)
  assert.deepEqual(Object.keys(state.values), [])
  const out = run([container('web', { cpuTotal: 9000, cpuSystem: 124000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
})

test('kept readings that cannot be read: no CPU in that run, said in the message, and fresh ones are kept', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  const key = Object.keys(state.values)[0]
  state.values[key] = '{"web-id'
  const out = run([container('web', { cpuTotal: 5000, cpuSystem: 112000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
  assert.equal(out.result.state, 'WARNING')
  assert.match(out.result.message, /^the CPU readings kept from the run before could not be read, so this run has no CPU \(.+\); 1 running$/)
  assert.equal(stateProbe(out.result, 'web').status, 'OK')
  const next = run([container('web', { cpuTotal: 6000, cpuSystem: 120000 })], {}, state)
  assert.deepEqual(next.result.streamValues['web/cpu'], { state: 'OK', value: '0.2500' })
  assert.equal(next.result.message, '1 running')
})

// ---- without ctx.state (an agent older than ST-65): what 1.1.0 did ---------------------------

test('without ctx.state: one stats call per running container that waits for the second sample, CPU from that answer', function () {
  const out = run([container('web', { cpuTotal: 5000, cpuSystem: 112000 }), STOPPED_ON_PURPOSE()])
  assert.deepEqual(statsCalls(out), ['/containers/web-id-0123456789abcdef/stats?stream=false'])
  assert.deepEqual(out.result.streamValues['web/cpu'], { state: 'OK', value: '0.2000' })
  assert.deepEqual(row(out.result, 'web', 'CPU'), { name: 'CPU', status: 'OK', message: '20.0%' })
  assert.equal(entry(out.result, 'web').cpuPercent, 20)
})

// ---- a stats call that fails -----------------------------------------------------------------
// Until 1.1.0 a running container whose stats call failed lost its CPU and memory without a word.

function assertStatsUnread(out, error) {
  const r = out.result
  const p = stateProbe(r, 'web')
  assert.equal(p.status, 'WARNING')
  assert.equal(p.message, 'Up 3 hours, its CPU and memory could not be read (' + error + ')')
  assert.deepEqual(r.streamValues['web/state'], { state: 'WARNING', value: 'running' })
  assert.equal(r.streamValues['web/cpu'], undefined)
  assert.equal(r.streamValues['web/memory'], undefined)
  assert.equal(r.state, 'WARNING')
  assert.equal(r.message, '1 without CPU and memory: web; 2 running')
  // the container next to it is untouched
  assert.equal(stateProbe(r, 'api').status, 'OK')
  assert.deepEqual(r.streamValues['api/memory'], { state: 'OK', value: '0.1953' })
  assert.deepEqual(out.actions, ['api/restart', 'api/stop', 'web/restart', 'web/stop'])
}

test('with ctx.state: a stats call that fails with 500 makes that container WARNING and names the error', function () {
  assertStatsUnread(run([container('web', { statsFails: { status: 500 } }), container('api')], {}, fakeState()), 'HTTP 500')
})

test('without ctx.state: a stats call that fails with 500 makes that container WARNING and names the error', function () {
  assertStatsUnread(run([container('web', { statsFails: { status: 500 } }), container('api')]), 'HTTP 500')
})

test('a stats failure carries the socket error when there is one', function () {
  assertStatsUnread(run([container('web', { statsFails: { status: 0, message: 'socket timeout' } }), container('api')], {}, fakeState()), 'socket timeout')
})

test('a stats answer that is not JSON is a failure of that container, not of the check', function () {
  const out = run([container('web', { statsBody: '<html>502</html>' }), container('api')], {}, fakeState())
  assert.equal(stateProbe(out.result, 'web').status, 'WARNING')
  assert.match(stateProbe(out.result, 'web').message, /^Up 3 hours, its CPU and memory could not be read \(unreadable answer: .+\)$/)
  assert.equal(stateProbe(out.result, 'api').status, 'OK')
})

test('a failing stats call adds to a container that is WARNING already', function () {
  const out = run([container('web', { inspectFails: { status: 500 }, statsFails: { status: 500 } })], {}, fakeState())
  const p = stateProbe(out.result, 'web')
  assert.equal(p.status, 'WARNING')
  assert.equal(p.message, 'Up 3 hours, its restart count could not be read (HTTP 500), its CPU and memory could not be read (HTTP 500)')
  assert.equal(out.result.message, '1 could not be inspected: web; 1 without CPU and memory: web; 1 running')
})

test('a container whose stats failed keeps no reading, and has no CPU in the run after', function () {
  const state = fakeState()
  run([container('web', { cpuTotal: 2000, cpuSystem: 100000 })], {}, state)
  run([container('web', { statsFails: { status: 500 } })], {}, state)
  assert.deepEqual(Object.keys(keptReadings(state)), [])
  const out = run([container('web', { cpuTotal: 9000, cpuSystem: 124000 })], {}, state)
  assert.equal(out.result.streamValues['web/cpu'], undefined)
  assert.equal(out.result.state, 'OK')
})

function assertGoneAtStats(out) {
  const r = out.result
  assert.equal(r.state, 'OK')
  assert.equal(r.message, '1 running')
  assert.deepEqual(r.scriptResult.services.map(function (s) { return s.name }), ['web'])
  assert.equal(r.streamValues['job/state'], undefined)
  assert.deepEqual(r.streamValues.containers, { state: 'OK', value: '1' })
  assert.deepEqual(r.streamValues.running, { state: 'OK', value: '1' })
  assert.deepEqual(r.data.summary, { total: 1, running: 1, stopped: 0, down: 0 })
  assert.deepEqual(out.actions, ['web/restart', 'web/stop'])
  assert.deepEqual(out.logRefs, [['web', 'docker://web']])
}

test('with ctx.state: a running container removed between its inspect and its stats (404) is left out', function () {
  const state = fakeState()
  assertGoneAtStats(run([HEALTHY(), container('job', { statsFails: { status: 404 } })], {}, state))
  assert.deepEqual(Object.keys(keptReadings(state)), ['web-id-0123456789abcdef'])
})

test('without ctx.state: a running container removed between its inspect and its stats (404) is left out', function () {
  assertGoneAtStats(run([HEALTHY(), container('job', { statsFails: { status: 404 } })]))
})

// ---- responseMs: what the whole run took ------------------------------------------------------

test('with ctx.state: responseMs is the list, the inspects and the stats together', function () {
  const out = run([container('web'), container('api'), STOPPED_ON_PURPOSE()], {}, fakeState())
  assert.equal(out.result.responseMs, LIST_MS + 3 * INSPECT_MS + 2 * ONE_SHOT_MS)
})

test('without ctx.state: responseMs is the list, the inspects and the stats together', function () {
  const out = run([container('web'), container('api'), STOPPED_ON_PURPOSE()])
  assert.equal(out.result.responseMs, LIST_MS + 3 * INSPECT_MS + 2 * STATS_MS)
})
