async function run(conn) {
  const { runSkill } = require('./_shared');
  return runSkill('cskh', conn);
}
module.exports = { key: 'cskh', run };
