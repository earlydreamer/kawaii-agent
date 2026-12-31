import ts from 'typescript';

const NAMED_COLORS = new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki
darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise
darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray
green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral
lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey
lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive
olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow
springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/));

// 앞에 글자나 / ? = & . 가 붙은 #은 URL fragment나 경로의 일부다.
const HEX = /(?<![\p{L}\p{N}_/?=&.-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\p{L}\p{N}_-])/giu;
const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|oklab|oklch)\(/gi;
const STATE_GLYPH = /[✓✕●▾▴☑☐]/gu;

const decodeEntities = (text: string): string => text
  .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
  .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));

type Wrapper = ts.ParenthesizedExpression | ts.AsExpression | ts.TypeAssertion | ts.SatisfiesExpression | ts.NonNullExpression;

/** 값은 그대로 두고 타입만 바꾸는 껍데기와 괄호. */
const isWrapper = (node: ts.Node): node is Wrapper => ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
  || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node);

function unwrapExpression(node: ts.Expression): ts.Expression {
  let inner = node;
  while (isWrapper(inner)) inner = inner.expression;
  return inner;
}

/** 리터럴만으로 이뤄진 식의 값. 템플릿과 +는 JavaScript처럼 문자열로 바꿔 잇는다. 변수가 섞이면 undefined다. */
function constantValue(expression: ts.Expression): string | number | boolean | null | undefined {
  const node = unwrapExpression(expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node)) {
    const value = constantValue(node.operand);
    if (typeof value !== 'number') return undefined;
    return node.operator === ts.SyntaxKind.MinusToken ? -value : node.operator === ts.SyntaxKind.PlusToken ? value : undefined;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      const value = constantValue(span.expression);
      if (value === undefined) return undefined;
      text += String(value) + span.literal.text;
    }
    return text;
  }
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return undefined;
  const left = constantValue(node.left);
  const right = constantValue(node.right);
  if (left === undefined || right === undefined) return undefined;
  if (typeof left === 'number' && typeof right === 'number') return left + right;
  return typeof left === 'string' || typeof right === 'string' ? String(left) + String(right) : undefined;
}

function constantString(expression: ts.Expression): string | undefined {
  const value = constantValue(expression);
  return typeof value === 'string' ? value : undefined;
}

const COLOR_NAME = /color$/i;

/** 속성 이름을 따옴표와 상수 계산까지 풀어 읽는다. 변수로 계산한 이름은 undefined다. */
function propertyName(name: ts.PropertyName | ts.JsxAttributeName): string | undefined {
  if (ts.isComputedPropertyName(name)) return constantString(name.expression);
  return ts.isJsxNamespacedName(name) ? name.name.text : name.text;
}

function assignedName(expression: ts.Expression): string | undefined {
  const target = unwrapExpression(expression);
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  return ts.isElementAccessExpression(target) ? constantString(target.argumentExpression) : undefined;
}

/** 숫자 리터럴이 색 속성의 값인지. 조건식과 타입 껍데기는 거쳐 올라가지만 함수 인자나 첨자는 값이 아니다. */
function isColorValue(node: ts.Node): boolean {
  let child = node;
  let parent = node.parent;
  while (isWrapper(parent) || ts.isJsxExpression(parent)
    || (ts.isConditionalExpression(parent) && parent.condition !== child)) {
    child = parent;
    parent = parent.parent;
  }
  let name: string | undefined;
  if (ts.isPropertyAssignment(parent) && parent.initializer === child) name = propertyName(parent.name);
  else if (ts.isJsxAttribute(parent)) name = propertyName(parent.name);
  else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === child) name = assignedName(parent.left);
  return name !== undefined && COLOR_NAME.test(name);
}

/** 소스를 파싱해 문자열·템플릿·JSX 텍스트의 해독된 값에서만 색 리터럴과 상태 글리프를 찾는다. 주석과 import 경로는 보지 않는다. */
export function findUiLiterals(code: string, fileName = 'source.tsx'): { colors: string[]; glyphs: string[] } {
  const colors: string[] = [];
  const glyphs: string[] = [];
  const inspect = (value: string, wholeString: boolean) => {
    colors.push(...(value.match(HEX) ?? []), ...(value.match(COLOR_FUNCTION) ?? []));
    if (wholeString && NAMED_COLORS.has(value.trim().toLowerCase())) colors.push(value);
    glyphs.push(...(value.match(STATE_GLYPH) ?? []));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isBinaryExpression(node) || ts.isTemplateExpression(node)) {
      const joined = constantString(node);
      if (joined !== undefined) { inspect(joined, true); return; }
    }
    if (ts.isNumericLiteral(node) && isColorValue(node)) colors.push(node.getText());
    if (ts.isStringLiteralLike(node)) {
      const inJsxAttribute = ts.isJsxAttribute(node.parent);
      inspect(inJsxAttribute ? decodeEntities(node.text) : node.text, true);
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) inspect(node.text, false);
    else if (ts.isJsxText(node)) inspect(decodeEntities(node.text), false);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, fileName.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX));
  return { colors, glyphs };
}
