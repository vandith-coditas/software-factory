const test = require('node:test'); const assert = require('node:assert');
const { add } = require('../src/math');
test('add', () => assert.equal(add(1, 2), 3));
