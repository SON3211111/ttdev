const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const original = fetch
const containers = { '18170': 'ttech-rag-eval-backend', '18171': 'ttech-rag-demo-backend' }
const workers = new Map()
global.fetch = async (input, init) => {
  const url = new URL(input)
  const container = containers[url.port]
  if (url.hostname !== '127.0.0.1' || !container
    || (url.pathname !== '/api/team/assistant' && !(url.port === '18170' && url.pathname.endsWith('/auth/login')))) {
    return original(input, init)
  }
  if (!workers.has(container)) {
    const proc = spawn('docker', ['exec', '-i', container, 'node', '/app/p0-eval/bridge.mjs'], { stdio: ['pipe','pipe','inherit'] })
    const queue = []
    const streams = [proc, proc.stdin, proc.stdout]
    const toggle = active => streams.forEach(stream => stream[active ? 'ref' : 'unref']?.())
    createInterface({ input: proc.stdout }).on('line', line => {
      const task = queue.shift()
      try {
        const result = JSON.parse(line)
        task.resolve(new Response(result.body, { status: result.status, headers: result.headers }))
      } catch (error) { task.reject(error) }
      if (!queue.length) toggle(false)
    })
    proc.on('exit', () => queue.splice(0).forEach(task => task.reject(new Error('Evaluation bridge exited'))))
    workers.set(container, { proc, queue, toggle })
    process.on('exit', () => proc.stdin.end())
  }
  const { proc, queue, toggle } = workers.get(container)
  return new Promise((resolve, reject) => {
    toggle(true)
    queue.push({ resolve, reject })
    proc.stdin.write(JSON.stringify({ path: url.pathname, body: init.body, headers: init.headers,
      stage: process.env.P0_STAGE }) + '\n')
  })
}
