/**
 * Outstanding work a host needs from a person.
 *
 * This probe reports `todos` and almost nothing else. It stays OK unless it cannot run,
 * because work and health are different questions: a box at 47% disk carrying 105 pending
 * updates is in no trouble at all and still needs someone. Making it WARNING would teach
 * people to ignore the colour.
 *
 * Every check degrades to silence rather than to a guess, and "silence" is stricter than it
 * sounds: only a POSITIVE finding is ever claimed. A check that came back empty is not
 * reported as checked, because the agent usually runs in a container that mounts only /proc
 * and the docker socket — so `test -f /var/run/reboot-required` succeeds, finds nothing, and
 * is indistinguishable from a host that genuinely needs no reboot. That exact conflation had
 * this probe announce "Nothing outstanding" on a host with 105 pending updates and a reboot
 * flag set. A command running is not the same as its answer being authoritative.
 */
function check(ctx) {
  var p = ctx.params || {}
  var diskThreshold = (p.disk_todo_percent || 85) / 100
  var todos = []
  var checked = []

  // ---- Disk headroom ---------------------------------------------------------------
  // Uses ctx.host, so this one works even where the agent has no shell.
  var disks = ctx.host.disks() || []
  var worstPct = 0, worstMount = '', worstFree = 0
  for (var i = 0; i < disks.length; i++) {
    var d = disks[i]
    if ((d.get('source') || 'unknown') === 'virtual') continue
    var pct = d.get('usedPercent')
    if (pct == null) continue
    pct = pct / 100
    if (pct > worstPct) {
      worstPct = pct
      worstMount = '' + (d.get('mount') || '/')
      var total = d.get('totalBytes'), used = d.get('usedBytes')
      worstFree = (total != null && used != null) ? (total - used) : 0
    }
  }
  if (disks.length > 0) {
    checked.push('disk')
    if (worstPct >= diskThreshold) {
      todos.push({
        id: 'disk-headroom',
        count: 1,
        label: 'Free disk space on ' + worstMount + ' — ' + Math.round(worstPct * 100) + '% used',
        urgency: worstPct >= 0.95 ? 'urgent' : (worstPct >= 0.90 ? 'soon' : ''),
        advice: 'About ' + Math.round(worstFree / 1073741824) + ' GiB left. Check `docker system df` '
              + 'and `journalctl --disk-usage` first — on these hosts those two are almost always '
              + 'the largest reclaimable items.'
      })
    }
  }

  // ---- Everything below reads the host's filesystem ---------------------------------
  // Reads FILES, never host binaries: apt-check needs python and apt libraries that the agent
  // image does not have, while /run/reboot-required and update-notifier's summary are plain
  // text. The agent normally runs in a container, so the host has to be mounted somewhere for
  // any of this to be visible — hostRoot names where. When it is not mounted, every check
  // below finds nothing and reports nothing, which is the correct answer to a question this
  // process cannot see.
  var hasShell = ctx.shell && typeof ctx.shell.run === 'function'
  if (hasShell) {
    var hostRoot = p.host_root != null ? ('' + p.host_root) : '/host'
    var probeRoot = ctx.shell.run('test -d ' + hostRoot + '/run && echo yes || echo no')
    if (!(probeRoot.ok && String(probeRoot.stdout).indexOf('yes') !== -1)) hostRoot = ''

    // A reboot the host is asking for itself. Only a POSITIVE finding counts — see the note at
    // the top of this file for why an absent file proves nothing.
    var rebootRes = ctx.shell.run('cat ' + hostRoot + '/run/reboot-required 2>/dev/null')
    if (rebootRes.ok && String(rebootRes.stdout).indexOf('restart required') !== -1) {
      checked.push('reboot')
      var pkgsRes = ctx.shell.run('wc -l < ' + hostRoot + '/run/reboot-required.pkgs 2>/dev/null')
      var pkgCount = 0
      if (pkgsRes.ok) {
        var pm = String(pkgsRes.stdout).match(/(\d+)/)
        if (pm) pkgCount = parseInt(pm[1], 10)
      }
      todos.push({
        id: 'reboot-required',
        count: 1,
        label: 'Reboot required',
        urgency: 'soon',
        advice: (pkgCount > 0 ? pkgCount + ' packages are waiting on it' : 'The package manager flagged this')
              + ', usually a kernel or libc update. It waits indefinitely, so it needs a window '
              + 'rather than a decision. Check what is running here before picking one.'
      })
    }

    // Pending updates, as a COUNT — the list itself lives in apt, and a hundred rows on the
    // board would bury everything else. update-notifier writes this summary on every apt run.
    var upRes = ctx.shell.run('cat ' + hostRoot + '/var/lib/update-notifier/updates-available 2>/dev/null')
    if (upRes.ok) {
      var text = String(upRes.stdout)
      var pend = text.match(/(\d+)\s+updates?\s+can\s+be\s+applied\s+immediately/)
      var sec = text.match(/(\d+)\s+of\s+these\s+updates?\s+(?:are|is)\s+standard\s+security\s+updates?/)
      if (pend) {
        checked.push('updates')
        var security = sec ? parseInt(sec[1], 10) : 0
        var other = parseInt(pend[1], 10) - security
        if (security > 0) {
          todos.push({
            id: 'security-updates',
            count: security,
            label: 'Security updates pending',
            urgency: 'urgent',
            advice: 'Run `apt-get -s dist-upgrade` first to see what moves, then apply. Security '
                  + 'updates are the subset worth an unscheduled window.'
          })
        }
        if (other > 0) {
          todos.push({
            id: 'package-updates',
            count: other,
            label: 'Package updates pending',
            urgency: 'whenever',
            advice: 'Non-security updates. Batch them with the next reboot window rather than '
                  + 'applying them on their own.'
          })
        }
      }
    }
    // A host with no update-notifier summary — an older Debian release, for one — reports no
    // work for updates rather than zero work, which would read as "nothing to do".
  }

  var total = 0
  for (var j = 0; j < todos.length; j++) total += todos[j].count

  // The message never claims to have checked something it could not answer. "Nothing found"
  // is honest; "Nothing outstanding (disk, reboot)" was not, because reboot was never visible.
  var message = total === 0
    ? (checked.length ? 'Nothing found (' + checked.join(', ') + ')' : 'Nothing visible from here')
    : total + (total === 1 ? ' item' : ' items') + ' outstanding'

  return {
    state: 'OK',
    message: message,
    streamValues: { '': { state: 'OK', value: '' + total } },
    todos: todos
  }
}
