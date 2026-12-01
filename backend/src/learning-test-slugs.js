// Match the source identifiers used by Progress Log. Preserve the full slug for every join.
const term = 'term-test-[1-9][0-9]*|term-test-[12]-k56';
const mini = 'mini-test-[a-z0-9-]+';
export const learningTestSlugSqlPattern = '^(' + term + '|' + mini + ')$';
export const learningTestSlugPattern = new RegExp(learningTestSlugSqlPattern, 'u');
export const learningTermSlugPattern = new RegExp('^(' + term + ')$', 'u');
