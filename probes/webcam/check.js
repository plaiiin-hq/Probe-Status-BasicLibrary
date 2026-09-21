function check(ctx) {
  var snap = (ctx.params.snapshot_url || '').trim()
  var stream = (ctx.params.stream_url || '').trim()

  if (!snap && !stream) {
    return { state: 'WARNING', message: 'No snapshot_url or stream_url configured' }
  }

  var sv = {}
  if (snap) sv.snapshot = { state: 'OK', value: snap }
  if (stream) sv.stream = { state: 'OK', value: stream }
  sv.lastSeen = { state: 'OK', value: '' + Date.now() }

  // Optional: HEAD the snapshot URL to confirm reachability; skip for stream URLs
  // since MJPEG endpoints typically don't respond to HEAD.
  var state = 'OK'
  var message = snap ? 'Snapshot + ' : ''
  if (stream) message += 'Stream'
  if (!message) message = 'Configured'

  if (snap) {
    try {
      var res = ctx.http.get(snap)
      if (!res.ok) {
        state = 'ERROR'
        message = 'Snapshot HTTP ' + res.status
      }
    } catch (e) {
      state = 'ERROR'
      message = 'Snapshot unreachable: ' + (e.message || e)
    }
  }

  return { state: state, message: message, streamValues: sv }
}
