async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('product', conn);
}
module.exports = { key: 'product', run };
