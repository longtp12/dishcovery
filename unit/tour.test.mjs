// Unit tests for the food tour logic. Run with: npm run test:unit (Node 22.6+).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { bestOrder, directionsUrl, optimizeStops, pathMeters, progress, nextStop, straightMeters } from '../src/tour.ts'

// Points along a street, about 100 m apart, given out of order.
const line = [0, 4, 1, 3, 2].map((k) => ({ lat: 21.03, lng: 105.85 + k * 0.001 }))

/** Brute force: the shortest open path over all orders (small n only). */
function bruteForce(points, from) {
  let best = Infinity
  const go = (order, left) => {
    if (!left.length) {
      best = Math.min(best, pathMeters(order.map((i) => points[i]), from))
      return
    }
    for (const i of left) go([...order, i], left.filter((j) => j !== i))
  }
  go([], points.map((_, i) => i))
  return best
}

// Deterministic pseudo-random points around Hoàn Kiếm.
function scatter(n, seed) {
  let s = seed
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
  return Array.from({ length: n }, () => ({ lat: 21.02 + rnd() * 0.03, lng: 105.84 + rnd() * 0.03 }))
}

describe('bestOrder', () => {
  test('walks a street end to end', () => {
    const order = bestOrder(line)
    const ks = order.map((i) => [0, 4, 1, 3, 2][i])
    assert.ok(ks.join() === '0,1,2,3,4' || ks.join() === '4,3,2,1,0', ks.join())
  })

  test('starts from the end nearest to you', () => {
    const order = bestOrder(line, { lat: 21.03, lng: 105.8545 })
    assert.equal([0, 4, 1, 3, 2][order[0]], 4)
  })

  test('is exactly the shortest for small tours', () => {
    for (const seed of [1, 2, 3, 4]) {
      const pts = scatter(7, seed)
      const from = scatter(1, seed + 100)[0]
      const got = pathMeters(bestOrder(pts, from).map((i) => pts[i]), from)
      assert.ok(Math.abs(got - bruteForce(pts, from)) < 1e-6)
    }
  })

  test('visits every stop once, also for long tours', () => {
    for (const n of [0, 1, 2, 12, 13, 40]) {
      const order = bestOrder(scatter(n, n + 7))
      assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i))
    }
  })

  test('long tours are much shorter than the given order', () => {
    const pts = scatter(60, 42)
    const given = pathMeters(pts)
    const got = pathMeters(bestOrder(pts).map((i) => pts[i]))
    assert.ok(got < given * 0.5, `${got} vs ${given}`)
  })

  test('100 stops plan quickly', () => {
    const t = performance.now()
    bestOrder(scatter(100, 9))
    assert.ok(performance.now() - t < 3000)
  })
})

describe('tours', () => {
  const where = (id) => ({ a: line[0], b: line[1], c: line[2], d: line[3], e: line[4] })[id]
  const stop = (placeId, status = 'pending') => ({ placeId, status })

  test('optimizeStops keeps finished stops first and orders the rest from the last one', () => {
    const stops = [stop('a', 'done'), stop('b'), stop('c'), stop('zz'), stop('d', 'skipped'), stop('e')]
    const out = optimizeStops(stops, where)
    assert.deepEqual(out.map((s) => s.placeId), ['a', 'd', 'c', 'e', 'b', 'zz'])
  })

  test('progress and nextStop ignore places removed from the list', () => {
    const tour = { stops: [stop('a', 'done'), stop('gone'), stop('b'), stop('c', 'skipped')] }
    const exists = (id) => id !== 'gone'
    assert.deepEqual(progress(tour, exists), { total: 3, done: 1, skipped: 1, left: 1 })
    assert.equal(nextStop(tour, exists).placeId, 'b')
  })

  test('directions link', () => {
    assert.equal(
      directionsUrl({ lat: 21.03, lng: 105.85 }, 'motorbike'),
      'https://www.google.com/maps/dir/?api=1&destination=21.03,105.85&travelmode=driving',
    )
    assert.match(directionsUrl({ lat: 1, lng: 2 }, 'walking'), /travelmode=walking$/)
  })

  test('distance sanity', () => {
    const m = straightMeters({ lat: 21.03, lng: 105.85 }, { lat: 21.03, lng: 105.851 })
    assert.ok(m > 95 && m < 110, String(m))
  })
})
