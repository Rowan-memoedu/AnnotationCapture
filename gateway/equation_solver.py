import ast
import hashlib
import json
from math import comb
import operator
import os
from pathlib import Path
import re
import sys

if sys.platform == "linux":
    import resource

    limit = 112 * 1024 * 1024
    resource.setrlimit(resource.RLIMIT_AS, (limit, limit))


def dependency_directory():
    lock = Path(__file__).with_name("algebra-requirements.txt")
    digest = hashlib.sha256(lock.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    installed = lock.parent.parent / "algebra-dependencies" / digest
    return Path(os.environ.get("ANNOTATION_ALGEBRA_DEPENDENCIES", installed))


sys.path.insert(0, str(dependency_directory()))
from sympy import Abs, E, FiniteSet, Integer, Rational, S, Symbol, exp, floor, pi, sign, simplify, solve_poly_system, solveset, together


RELATION = re.compile(r"(<=|>=|!=|=|<|>)")
INEQUALITIES = {"<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge}
CONSTANTS = {"e": E, "pi": pi, "π": pi}


def algebra_expression(source, symbols, guards, resolve_name=None):
    source = source.strip().replace("^", "**")
    tree = ast.parse(source, mode="eval")
    if len(list(ast.walk(tree))) > 100:
        raise ValueError("Condition expression too large")

    def visit(node, power_depth=0):
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Pow):
            power_depth += 1
            if power_depth > 2:
                raise ValueError("Nested powers exceed the algebra limit")
        if isinstance(node, ast.Constant) and type(node.value) in (float, int):
            literal = ast.get_source_segment(source, node)
            if re.fullmatch(r"(?:[0-9]+\.?[0-9]*|\.[0-9]+)", literal) and len(literal) <= 24:
                return Rational(literal)
        if isinstance(node, ast.Name):
            name = ast.get_source_segment(source, node)
            if name in CONSTANTS:
                return CONSTANTS[name]
            if name != "i" and re.fullmatch(r"[^\W\d]\w{0,11}", name):
                if resolve_name is not None:
                    return resolve_name(name)
                return symbols.setdefault(name, Symbol(name, real=True))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            value = visit(node.operand, power_depth)
            return -value if isinstance(node.op, ast.USub) else value
        if (resolve_name is not None and isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and
                node.func.id == "binom" and len(node.args) == 2 and not node.keywords):
            n, k = (visit(arg, power_depth) for arg in node.args)
            if n.is_Integer and k.is_Integer and 0 <= k <= n <= 10000:
                return Integer(comb(int(n), int(k)))
            raise ValueError("Unsupported binomial arguments")
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and
                node.func.id in {"sqrt", "abs", "exp"} and len(node.args) == 1 and not node.keywords):
            value = visit(node.args[0], power_depth)
            if node.func.id == "abs":
                return Abs(value)
            if node.func.id == "exp":
                if resolve_name is not None and Abs(value) <= 100:
                    return exp(value)
                raise ValueError("Unsupported exponential value")
            guards.append((value, ">="))
            return value ** Rational(1, 2)
        if isinstance(node, ast.BinOp):
            left, right = visit(node.left, power_depth), visit(node.right, power_depth)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            if isinstance(node.op, ast.Div):
                guards.append((right, "!="))
                return left / right
            if isinstance(node.op, ast.Pow) and resolve_name is not None and left == E and Abs(right) <= 100:
                return exp(right)
            if (isinstance(node.op, ast.Pow) and resolve_name is not None and
                    isinstance(left, Rational) and right.is_Integer and abs(right) <= 10000 and
                    max(abs(int(left.p)).bit_length(), int(left.q).bit_length()) * abs(right) <= 8192):
                if left == 0 and right < 0:
                    raise ValueError("Zero base with a negative power")
                return left ** right
            if isinstance(node.op, ast.Pow) and isinstance(right, Rational) and abs(right.p) <= 8 and right.q <= 4:
                if right.q != 1:
                    guards.append((left, ">="))
                if right < 0:
                    guards.append((left, "!="))
                return left ** right
        raise ValueError("Unsupported algebra expression")

    return visit(tree.body)


def solve_conditions(rows):
    symbols, guards, relations = {}, [], []
    for row in rows:
        left, comparison, right = RELATION.split(row)
        delta = algebra_expression(left, symbols, guards) - algebra_expression(right, symbols, guards)
        relations.append((delta, comparison))
    variables = tuple(symbols.values())
    equations = [delta for delta, comparison in relations if comparison == "="]
    if not equations or not 1 <= len(variables) <= 4:
        raise ValueError("Invalid condition system")
    if len(variables) == 1:
        solutions = S.Reals
        for equation in equations:
            solutions = solutions.intersect(solveset(equation, variables[0], domain=S.Reals))
        if not isinstance(solutions, FiniteSet):
            raise ValueError("Conditions do not give finitely many exact values")
        candidates = [(value,) for value in solutions]
    else:
        polys = [together(equation).as_numer_denom()[0] for equation in equations]
        candidates = solve_poly_system(polys, *variables, strict=True) or []

    accepted = set()
    for candidate in candidates:
        if any(value.is_real is False for value in candidate):
            continue
        if any(value.is_real is not True for value in candidate):
            raise ValueError("Could not establish real values")
        values = dict(zip(variables, candidate))
        for delta, comparison in guards + relations:
            reduced = simplify(delta.subs(values))
            if comparison == "=":
                result = reduced.is_zero
            elif comparison == "!=":
                zero = reduced.is_zero
                result = None if zero is None else not zero
            else:
                result = INEQUALITIES[comparison](reduced, Integer(0))
            if result is False or result is S.false:
                break
            if result is not True and result is not S.true:
                raise ValueError("Could not verify a condition")
        else:
            accepted.add(candidate)
    if len(accepted) != 1:
        raise ValueError("Conditions do not establish one exact assignment")
    values = next(iter(accepted))
    result = []
    for name, value in zip(symbols, values):
        text = re.sub(r"\bE\b", "e", str(value)).replace("**", "^")
        if len(text) > 256 or re.search(r"[A-Za-z_]", re.sub(r"\b(?:e|pi|sqrt)\b", "", text)):
            raise ValueError("Exact value cannot be rendered by the calculator")
        result.append(f"{name}={text}")
    return result


def numeric_value(expression, bindings):
    values, visiting, guards = {}, set(), []

    def resolve(name):
        if name in values:
            return values[name]
        if name in visiting or name not in bindings:
            raise ValueError("Unresolved calculation variable")
        visiting.add(name)
        values[name] = algebra_expression(bindings[name], {}, guards, resolve)
        visiting.remove(name)
        return values[name]

    value = algebra_expression(expression, {}, guards, resolve)
    if value.is_real is not True or value.is_finite is not True:
        raise ValueError("Choice calculation must be a finite real value")
    if any(guard.is_zero is not False if relation == "!=" else guard.is_nonnegative is not True
           for guard, relation in guards):
        raise ValueError("Choice calculation is outside its domain")
    return value


def numeric_components(expression, bindings):
    parts = expression.split("±")
    values = tuple(numeric_value(part, bindings) for part in parts)
    if len(values) > 2 or len(values) == 2 and values[1].is_nonnegative is not True:
        raise ValueError("Choice interval requires a nonnegative margin")
    return values


def round_choice_value(value, decimal_places):
    if decimal_places is None:
        return value
    scale = Integer(10) ** decimal_places
    rounded = floor(Abs(value) * scale + Rational(1, 2))
    if rounded.is_Integer is not True:
        raise ValueError("Could not establish the rounded result")
    return sign(value) * rounded / scale


def display_choice_value(value, places):
    if not places:
        return str(value)
    scaled = int(value * 10 ** places)
    digits = str(abs(scaled)).zfill(places + 1)
    return ("-" if scaled < 0 else "") + digits[:-places] + "." + digits[-places:]


def match_numeric_choice(expression, bindings, options, decimal_places):
    values = numeric_components(expression, bindings)
    return match_choice_values(values, options, decimal_places)


def match_choice_values(values, options, decimal_places):
    places = decimal_places if isinstance(decimal_places, list) else [decimal_places] * len(values)
    if len(places) != len(values):
        return None
    values = tuple(round_choice_value(value, place) for value, place in zip(values, places))
    matches = []
    for key, option in options.items():
        target = numeric_components(option, {})
        if len(target) != len(values):
            continue
        same = [simplify(value - expected).is_zero for value, expected in zip(values, target)]
        if False in same:
            continue
        if None in same:
            raise ValueError("Could not compare the choice exactly")
        matches.append(key)
    return {
        "option": matches[0] if len(matches) == 1 else None,
        "value": " ± ".join(map(str, values)),
        "display": " ± ".join(display_choice_value(value, place) for value, place in zip(values, places)),
    }


def match_dropdown_values(entries, fields):
    results = []
    for entry in entries:
        matches = {}
        try:
            values = numeric_components(entry["expression"], entry["bindings"])
        except (ValueError, SyntaxError, ZeroDivisionError):
            results.append(matches)
            continue
        for field, spec in fields.items():
            try:
                match = match_choice_values(values, spec["options"], spec["decimal_places"])
            except (ValueError, SyntaxError, ZeroDivisionError):
                continue
            if match and match["option"] is not None:
                matches[field] = match["option"]
        results.append(matches)
    return results


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.read())
        if isinstance(request, list):
            result = solve_conditions(request)
        elif request.get("operation") == "dropdowns":
            result = match_dropdown_values(request["entries"], request["fields"])
        else:
            result = match_numeric_choice(**request)
        print(json.dumps(result))
    except Exception:
        # A rejected condition is a normal review outcome. Do not echo handwritten input.
        print("null")
