import assert from "node:assert/strict";
import test from "node:test";
import { stagingDatabaseMatches } from "../env";
import { decodeShippingHistory } from "../orders/shipping-state";

test("staging database identity including pooler",()=>{
  const host="ep-wild-hat-aocevpu6.c-2.ap-southeast-1.aws.neon.tech";
  const good="postgresql://"+host+"/staging";
  assert(stagingDatabaseMatches(good));
  assert(stagingDatabaseMatches(good.replace(".c-","-pooler.c-")));
  for(const value of ["",good.replace("staging","other"),good.replace(host,"example.invalid"),good+"?host=example.invalid"])
    assert.equal(stagingDatabaseMatches(value),false);
});
test("damaged shipping history cannot silently clear a hold",()=>{
  const row=(version:number)=>({value:{action:"hold",date:"2026-12-01T00:00:00Z",state:{version,hold:true}}});
  assert.equal(decodeShippingHistory([row(1)]).current.hold,true);
  for(const history of [[row(2)],[row(1),row(1)],[{value:"{"}],[{value:{}}]])
    assert.throws(()=>decodeShippingHistory(history),/INVALID_SHIPPING_HISTORY/);
});
