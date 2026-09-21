// Keep the N newest files matching the probe pattern; delete the rest.
function action(ctx) {
  var path = ctx.params.path
  var pattern = ctx.params.pattern || '*'
  var recursive = !!ctx.params.recursive
  var keep = parseInt(ctx.params.keep) || 10
  if (!path) return { state: 'ERROR', message: 'path required' }

  var quoted = "'" + path.replace(/'/g, "'\\''") + "'"
  var depth = recursive ? '' : '-maxdepth 1'
  var nameExpr = "-name '" + pattern.replace(/'/g, "'\\''") + "'"
  // List oldest-first, skip the newest `keep`, delete the rest.
  var cmd =
    'if find --version >/dev/null 2>&1; then ' +
    '  find ' + quoted + ' ' + depth + ' -type f ' + nameExpr + ' -printf "%T@ %p\\n" 2>/dev/null | sort -rn | tail -n +' + (keep + 1) + ' | cut -d" " -f2- | xargs -r rm -f -- ; ' +
    'else ' +
    '  find ' + quoted + ' ' + depth + ' -type f ' + nameExpr + ' 2>/dev/null | while IFS= read -r f; do stat -f "%m %N" "$f"; done | sort -rn | tail -n +' + (keep + 1) + ' | sed "s/^[0-9.]* //" | tr "\\n" "\\0" | xargs -0 rm -f -- ; ' +
    'fi'

  var res = ctx.shell.run(cmd, 60)
  if (!res.ok) return { state: 'ERROR', message: 'Prune failed', data: { stderr: res.stderr } }
  return { state: 'OK', message: 'Kept latest ' + keep + ' file(s)' }
}
