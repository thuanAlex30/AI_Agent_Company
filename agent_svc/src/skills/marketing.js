async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('marketing', conn);
}
module.exports = { key: 'marketing', run };
