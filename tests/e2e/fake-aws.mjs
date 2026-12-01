#!/usr/bin/env node
// Minimal stand-in for the AWS CLI, backed by a JSON file (S3MAN_FAKE_STATE), used by the E2E tests.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const statePath = process.env.S3MAN_FAKE_STATE
const state = JSON.parse(readFileSync(statePath, 'utf8'))
const args = process.argv.slice(2)
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2))
const fail = (message) => {
  process.stderr.write(`${message}\n`)
  process.exit(254)
}
const flag = (name) => {
  const withEquals = args.find((arg) => arg.startsWith(`${name}=`))
  if (withEquals) return withEquals.slice(name.length + 1)
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const key = (bucket, objectKey) => `${bucket}/${objectKey}`
const etagOf = () => `"etag-${++state.counter}"`
const objectsIn = (bucket, prefix) => Object.entries(state.objects).filter(([id]) => id.startsWith(key(bucket, prefix)))

const [group, command] = args
if (group === 'configure' && command === 'list-profiles') {
  process.stdout.write('default\ndev\n')
} else if (group === 's3api' && command === 'list-buckets') {
  process.stdout.write(JSON.stringify({ Buckets: [{ Name: 'alpha-bucket', CreationDate: '2026-01-01T00:00:00+00:00' }] }))
} else if (group === 's3api' && command === 'list-objects-v2') {
  // Listings are read-only, so they go to a separate file instead of racing the shared state file.
  appendFileSync(`${statePath}.listings`, `${args.join(' ')}\n`)
  const bucket = flag('--bucket')
  const prefix = flag('--prefix') ?? ''
  const matches = objectsIn(bucket, prefix).map(([id, value]) => ({
    Key: id.slice(bucket.length + 1),
    Size: value.body.length,
    LastModified: '2026-02-02T10:00:00+00:00',
    StorageClass: 'STANDARD',
    ETag: value.etag,
  }))
  if (flag('--query') === 'Contents[].Size') {
    process.stdout.write(matches.length ? JSON.stringify(matches.map((m) => m.Size)) : 'null')
  } else if (flag('--max-items') === '1') {
    process.stdout.write(JSON.stringify(matches.length ? { Contents: matches.slice(0, 1) } : {}))
  } else {
    if (!args.includes('--delimiter')) {
      process.stdout.write(JSON.stringify({ Contents: matches }))
      process.exit(0)
    }
    const folders = new Set()
    const files = []
    for (const match of matches) {
      const rest = match.Key.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash >= 0) folders.add(`${prefix}${rest.slice(0, slash + 1)}`)
      else files.push(match)
    }
    process.stdout.write(JSON.stringify({ CommonPrefixes: [...folders].map((Prefix) => ({ Prefix })), Contents: files }))
  }
} else if (group === 's3api' && command === 'head-object') {
  const object = state.objects[key(flag('--bucket'), flag('--key'))]
  if (!object) fail('An error occurred (404) when calling the HeadObject operation: Not Found')
  process.stdout.write(
    JSON.stringify({
      ETag: object.etag,
      ContentLength: object.body.length,
      LastModified: 'Mon, 02 Feb 2026 10:00:00 GMT',
      ContentType: 'text/plain',
    }),
  )
} else if (group === 's3' && command === 'cp') {
  const [source, destination] = args.slice(2, 4)
  const recursive = args.includes('--recursive')
  const parse = (uri) => {
    const [bucket, ...rest] = uri.slice(5).split('/')
    return { bucket, key: rest.join('/') }
  }
  state.log.push(args.join(' '))
  if (source.startsWith('s3://') && destination.startsWith('s3://')) {
    const from = parse(source)
    const to = parse(destination)
    const matches = recursive ? objectsIn(from.bucket, from.key) : [[key(from.bucket, from.key), state.objects[key(from.bucket, from.key)]]]
    for (const [id, value] of matches) {
      const relative = recursive ? id.slice(key(from.bucket, from.key).length) : ''
      state.objects[key(to.bucket, `${to.key}${relative}`)] = { body: value.body, etag: etagOf() }
    }
  } else if (source.startsWith('s3://')) {
    const from = parse(source)
    const object = state.objects[key(from.bucket, from.key)]
    if (!object) fail('An error occurred (NoSuchKey) when calling the GetObject operation')
    writeFileSync(destination, object.body)
  } else {
    const to = parse(destination)
    state.objects[key(to.bucket, to.key)] = { body: readFileSync(source, 'utf8'), etag: etagOf() }
  }
  save()
} else {
  fail(`fake-aws: unsupported command: ${args.join(' ')}`)
}
