const test=require('node:test');const assert=require('node:assert/strict');const {toMinorUnits,fromMinorUnits,multiplyMinorByRate}=require('../../src/utils/money');
test('converts EUR, GBP and GMD to integer minor units',()=>{for(const currency of ['EUR','GBP','GMD']){assert.equal(toMinorUnits('125.50',currency),12550);assert.equal(fromMinorUnits(12550,currency),'125.50');}});
test('rejects unsupported currencies, zero, negatives, malformed amounts and excessive decimals',()=>{for(const [amount,currency] of [[10,'USD'],[0,'GMD'],[-1,'EUR'],['1.234','EUR'],['1e3','GMD'],['','GBP'],['Infinity','EUR']])assert.throws(()=>toMinorUnits(amount,currency));});
test('rejects unsafe integer values',()=>assert.throws(()=>toMinorUnits('90071992547410.00','GMD')));

test('calculates payout minor units with decimal-safe half-up rounding',()=>{assert.equal(multiplyMinorByRate(1000,1.2345),1235);assert.equal(multiplyMinorByRate(1000,0.1),100);assert.equal(multiplyMinorByRate(2500,1.2),3000);});
test('rejects exchange rates with unsupported precision or unsafe payout results',()=>{assert.throws(()=>multiplyMinorByRate(1000,1.123456789));assert.throws(()=>multiplyMinorByRate(Number.MAX_SAFE_INTEGER,1000000));});
