async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('finance', conn);
}
module.exports = { key: 'finance', run };
