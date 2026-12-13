// From sdk/, run npm run build followed by node --test test/receipt-shape.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { withRegister } from "../dist/index.js";

const resource = "https://merchant.invalid/document";
const order = Object.freeze({
  transaction: "tx-42", network: "eip155:8453", asset: "fixture-token",
  amount: "2000000", payTo: "seller", payer: "buyer", resource, method: "GET"
});

async function record(seesChallenge, status = 200) {
  const saved = [], errors = [];
  let requests = 0;
  const wrapped = withRegister(async (url, init) => {
    assert.equal(url, resource);
    requests++;
    if (!init?.headers?.["payment-signature"]) {
      const { network, payTo, asset, amount } = order;
      return new Response(JSON.stringify({ accepts: [{ network, payTo, asset, amount }] }), { status: 402 });
    }
    const { transaction, network, payer } = order;
    const encoded = btoa(JSON.stringify({ transaction, network, payer }));
    return new Response("file", { status, headers: { "payment-response": encoded } });
  }, {
    batchSize: 1, endpoint: "https://capture.invalid",
    onError: e => errors.push(e),
    fetchForUpload: async (url, init) => {
      assert.equal(url, "https://capture.invalid/api/v1/receipts");
      saved.push(...JSON.parse(init.body).receipts);
      return new Response("{}");
    }
  });
  if (seesChallenge) assert.equal((await wrapped(resource)).status, 402);
  const response = await wrapped(resource, { headers: { "payment-signature": btoa("{}") } });
  assert.equal(response.status, status);
  assert.equal(await response.text(), "file");
  assert.equal(requests, seesChallenge ? 2 : 1);
  assert.deepEqual(errors, []);
  assert.equal(saved.length, 1);
  return saved[0];
}

test("the wrapper that sees the challenge retains its quote", async () => {
  const r = await record(true);
  assert.equal(r.txRef, order.transaction);
  assert.equal(r.amountAtomic, order.amount);
  assert.equal(r.asset, order.asset);
  assert.equal(r.payee, order.payTo);
  assert.equal(r.delivered, true);
});

test("without the challenge, price, token and payee remain unobserved", async () => {
  const r = await record(false);
  assert.equal(r.txRef, order.transaction);
  assert.equal(r.network, order.network);
  assert.equal(r.amountAtomic, null);
  assert.equal(r.asset, null);
  assert.equal(r.payee, null);
  assert.equal(r.delivered, true);
});

test("a payment response does not guarantee delivery", async () => {
  const r = await record(true, 503);
  assert.equal(r.txRef, order.transaction);
  assert.equal(r.responseStatus, 503);
  assert.equal(r.delivered, false);
});
