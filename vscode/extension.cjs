const vscode = require('vscode')
const http = require('node:http')
let pairing, timer, badge

function disconnect() {
  pairing = ''
  clearTimeout(timer)
  badge?.hide()
}
function schedule() {
  clearTimeout(timer)
  if (!pairing) return
  timer = setTimeout(() => {
    const editor = vscode.window.activeTextEditor
    const uri = editor?.document.uri
    const folder = uri && vscode.workspace.getWorkspaceFolder(uri)
    const relative =
      folder && uri.scheme === 'file' ? vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/') : ''
    const blocked =
      !relative ||
      /(^|\/)\.|secret|password|credential|(?:access|refresh)token|\.pem$|\.key$|id_rsa|\.env/i.test(
        relative,
      )
    const body = JSON.stringify(
      blocked
        ? { blocked: true, project: '', path: '', start: 1, end: 1 }
        : {
            project: folder.uri.path.split('/').pop(),
            path: relative,
            start: editor.selection.start.line + 1,
            end: editor.selection.end.line + 1,
          },
    )
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 8765,
        path: '/api/editor',
        method: 'POST',
        timeout: 2000,
        headers: {
          'x-pair': pairing,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume()
        if (res.statusCode !== 200) disconnect()
      },
    )
    req.on('timeout', () => req.destroy())
    req.on('error', disconnect)
    req.end(body)
  }, 200)
}

function activate(ctx) {
  badge = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right)
  badge.text = '$(link) CodeMentor'
  badge.tooltip = 'Sending relative path and selection lines. Click to disconnect.'
  badge.command = 'codementor.disconnect'
  ctx.subscriptions.push(
    badge,
    vscode.commands.registerCommand('codementor.connect', async () => {
      const code = await vscode.window.showInputBox({
        password: true,
        prompt: 'CodeMentor Live pairing code for 127.0.0.1:8765',
      })
      if (!code || !/^[\w-]{32}$/.test(code.trim())) return
      pairing = code.trim()
      badge.show()
      schedule()
    }),
    vscode.commands.registerCommand('codementor.disconnect', disconnect),
    vscode.window.onDidChangeActiveTextEditor(schedule),
    vscode.window.onDidChangeTextEditorSelection(schedule),
  )
}
module.exports = { activate, deactivate: disconnect }
