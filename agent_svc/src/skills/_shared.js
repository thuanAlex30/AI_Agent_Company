// _shared.js — cau noi giua skill cu (key/run) va lop agent chuyen mon moi.
//
// 1 skill = 1 agent nghiep vu chay tren runtime chung + overview chung.
// Khong query lai DB 12 lan, khong lap code chan doan 12 ban.
async function runSkill(key, conn) {
  const ov = require('../overview');
  const definitions = require('../agents/definitions');
  const { runAgent } = require('../agents/runtime');
  const def = definitions.get(key);
  if (!def) throw new Error(`Khong co agent dinh nghia cho ${key}`);
  const context = await ov.getOverview(conn);
  return runAgent(def, { ov: context, signal: context });
}
module.exports = { runSkill };
