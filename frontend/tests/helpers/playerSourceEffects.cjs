const assert = require('node:assert/strict');
const ts = require('typescript');

// Select direct Player statements by AST structure, then execute their unchanged
// source text. Guards, formatting and neighboring effects may evolve independently.
function declares(statement, name) {
    return ts.isVariableStatement(statement)
        && statement.declarationList.declarations.some((declaration) =>
            ts.isIdentifier(declaration.name) && declaration.name.text === name);
}

function playerStatements(sourceFile) {
    const components = sourceFile.statements.filter((statement) => declares(statement, 'Player'));
    assert.equal(components.length, 1, 'Expected one top-level Player component');
    const declaration = components[0].declarationList.declarations.find((item) =>
        ts.isIdentifier(item.name) && item.name.text === 'Player');
    assert.ok(ts.isArrowFunction(declaration.initializer) && ts.isBlock(declaration.initializer.body));
    return declaration.initializer.body.statements;
}

function isCall(node, receiver, name) {
    if (!ts.isCallExpression(node)) return false;
    const expression = node.expression;
    if (receiver === null) return ts.isIdentifier(expression) && expression.text === name;
    return ts.isPropertyAccessExpression(expression)
        && ts.isIdentifier(expression.expression) && expression.expression.text === receiver
        && expression.name.text === name;
}

function containsCall(node, receiver, name) {
    if (isCall(node, receiver, name)) return true;
    return ts.forEachChild(node, (child) => containsCall(child, receiver, name)) === true;
}

function findPlayerVariable(sourceFile, name) {
    const matches = playerStatements(sourceFile).filter((statement) => declares(statement, name));
    assert.equal(matches.length, 1, 'Expected one direct Player declaration for ' + name);
    return matches[0];
}

function findPlayerEffect(sourceFile, receiver, name) {
    const matches = playerStatements(sourceFile).filter((statement) => {
        if (!ts.isExpressionStatement(statement) || !isCall(statement.expression, 'React', 'useEffect')) return false;
        const callback = statement.expression.arguments[0];
        return callback && ts.isArrowFunction(callback) && containsCall(callback.body, receiver, name);
    });
    assert.equal(matches.length, 1, 'Expected one direct Player effect calling ' + (receiver ? receiver + '.' : '') + name);
    return { statement: matches[0], callback: matches[0].expression.arguments[0] };
}

module.exports = { findPlayerVariable, findPlayerEffect };
