async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('ceo', conn);
}
module.exports = { key: 'ceo', run };
