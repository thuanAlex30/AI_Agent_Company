async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('sales', conn);
}
module.exports = { key: 'sales', run };
