function check(ctx) {
  return {
    state: 'OK',
    message: 'demo running',
    streamValues: {
      'cpu':       { value: 0.62, state: 'OK' },
      'load':      { value: 1.4,  state: 'OK' },
      'uptime':    { value: 90000, state: 'OK' },
      'bytes':     { value: 1572864000, state: 'OK' },
      'cores/0':   { value: 35, state: 'OK' },
      'cores/1':   { value: 22, state: 'OK' },
      'cores/2':   { value: 48, state: 'OK' },
      'cores/3':   { value: 19, state: 'OK' },
      'status':    { value: 'READY', state: 'OK' },
      'bearing':   { value: 127, state: 'OK' },
      'electrons': { value: 4, state: 'OK' },
      'candles':   { value: 7, state: 'OK' },
      'counter':   { value: 142857, state: 'OK' }
    },
    scriptResult: {
      files: [
        { name: 'app-1.log', path: '/var/log/app-1.log', size: 4096, mtime: 1000, age: 60 },
        { name: 'app-2.log', path: '/var/log/app-2.log', size: 8192, mtime: 990, age: 600 },
        { name: 'app-3.log', path: '/var/log/app-3.log', size: 12288, mtime: 980, age: 3600 },
        { name: 'app-4.log', path: '/var/log/app-4.log', size: 2048, mtime: 970, age: 7200 },
        { name: 'app-5.log', path: '/var/log/app-5.log', size: 16384, mtime: 960, age: 86400 }
      ],
      logs: [
        '  heartbeat ok (12ms)',
        '  cache primed',
        '~ throttle engaged at 60%',
        '  tick 314159',
        '  connected to upstream',
        '~ slow query: 820ms',
        '  commit succeeded',
        '! retried 3 times',
        '  backoff 2s'
      ]
    }
  };
}
