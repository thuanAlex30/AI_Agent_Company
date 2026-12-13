async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('qa', conn);
}
module.exports = { key: 'qa', run };
