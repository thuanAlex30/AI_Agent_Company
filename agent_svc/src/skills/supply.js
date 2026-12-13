async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('supply', conn);
}
module.exports = { key: 'supply', run };
