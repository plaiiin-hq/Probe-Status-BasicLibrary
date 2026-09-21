// The agent calls check(ctx); this was written as run(ctx) and so failed on every agent
// with "check is not defined" from the day it shipped.
function check(ctx) {
  var path = ctx.params.path
  var pattern = ctx.params.pattern || '*'
  var recursive = !!ctx.params.recursive
  var max = parseInt(ctx.params.max_list) || 200
  var warnCount = parseInt(ctx.params.warn_count) || 100
  var errorCount = parseInt(ctx.params.error_count) || 500

  if (!path) return { state: 'ERROR', message: 'path param required' }

  // Portable macOS + Linux listing: `find` prints paths, xargs -I runs stat per path.
  // Output lines look like "<mtime> <size> <path>" sorted newest-first, capped.
  var depth = recursive ? '' : '-maxdepth 1'
  var q = "'" + path.replace(/'/g, "'\\''") + "'"
  var namePat = "'" + pattern.replace(/'/g, "'\\''") + "'"
  var statCmd = 'stat -f "%m %z %N"'
  // Fall back to GNU stat if BSD stat flags fail.
  var cmd =
    'export LC_ALL=C; ' +
    '(find ' + q + ' ' + depth + ' -type f -name ' + namePat + ' 2>/dev/null ' +
    ' | while IFS= read -r f; do ' +
    '   ' + statCmd + ' "$f" 2>/dev/null || stat -c "%Y %s %n" "$f" 2>/dev/null; ' +
    ' done ' +
    ' | sort -rn ' +
    ' | head -n ' + max + ') 2>/dev/null'

  var res = ctx.shell.run(cmd, 30)

  var files = []
  var totalBytes = 0
  var now = Date.now() / 1000
  var oldest = 0, newest = 0

  var lines = (res.stdout || '').split('\n')
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    if (!line) continue
    var sp1 = line.indexOf(' ')
    var sp2 = line.indexOf(' ', sp1 + 1)
    if (sp1 < 0 || sp2 < 0) continue
    var mtime = parseFloat(line.substring(0, sp1))
    var size = parseInt(line.substring(sp1 + 1, sp2)) || 0
    var fp = line.substring(sp2 + 1)
    if (!fp) continue
    var name = fp.substring(fp.lastIndexOf('/') + 1)
    var age = now - mtime
    files.push({ name: name, path: fp, size: size, mtime: mtime, age: Math.round(age) })
    totalBytes += size
    if (age > oldest) oldest = age
    if (newest === 0 || age < newest) newest = age
  }

  var count = files.length
  var state = count >= errorCount ? 'ERROR' : count >= warnCount ? 'WARNING' : 'OK'

  return {
    state: state,
    message: count + ' file' + (count === 1 ? '' : 's'),
    streamValues: {
      '': { value: count, state: state },
      'count': { value: count, state: state },
      'total_bytes': { value: totalBytes, state: 'OK' },
      'oldest_age_s': { value: Math.round(oldest), state: 'OK' },
      'newest_age_s': { value: Math.round(newest), state: 'OK' }
    },
    scriptResult: { files: files }
  }
}
