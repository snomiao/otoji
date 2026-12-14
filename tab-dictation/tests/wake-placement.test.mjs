import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('../wake-client.js',import.meta.url),'utf8')
const position=runInNewContext('('+source.slice(source.indexOf('function position(r,width,view'),source.indexOf('function overlay(el,items)'))+')')
const view={left:10,top:60,right:330,bottom:410}
const box=(left,top,right,bottom)=>({left,top,right,bottom})

test('oversized editor keeps its name inside the visible viewport, including when zoomed',()=>{
  const r=box(-20,-10,700,800)
  assert.deepEqual([...position(r,90,view,[],[r])],[10,60])
  const occupied=[box(10,60,100,84),box(102,60,192,84),box(194,60,284,84)]
  assert.deepEqual([...position(r,90,view,occupied,[r])],[10,86])
})

test('name moves above the field if another name, input, or OTOJI pill blocks the bottom',()=>{
  const r=box(50,180,280,230), obstacle=box(40,232,280,275)
  assert.deepEqual([...position(r,90,view,[],[r])],[50,232])
  assert.deepEqual([...position(r,90,view,[obstacle],[r])],[50,154])
  assert.deepEqual([...position(r,90,view,[],[r,obstacle])],[50,154])
})
