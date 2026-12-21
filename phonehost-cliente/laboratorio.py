"""Interpretador de exemplos curtos. Nunca executa bytecode fornecido por clientes."""
import ast
import json
import operator
import sys

BINARY = {ast.Add:operator.add, ast.Sub:operator.sub, ast.Mult:operator.mul,
          ast.FloorDiv:operator.floordiv, ast.Mod:operator.mod, ast.Div:operator.truediv}
COMPARE = {ast.Eq:operator.eq, ast.NotEq:operator.ne, ast.Lt:operator.lt,
           ast.LtE:operator.le, ast.Gt:operator.gt, ast.GtE:operator.ge}


class Demo:
    def __init__(self):
        self.steps = 4096
        self.values = {}
        self.output = ""
        self.line = 1

    def tick(self, node):
        self.line = node.lineno
        self.steps -= 1
        if self.steps < 0:
            raise ValueError

    def expression(self, node):
        self.tick(node)
        if isinstance(node, ast.Constant):
            value = node.value
        elif isinstance(node, ast.Name):
            value = self.values[node.id]
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd,ast.USub)):
            number = self.expression(node.operand)
            if type(number) not in (int,float):
                raise ValueError
            value = number if isinstance(node.op,ast.UAdd) else -number
        elif isinstance(node, ast.BinOp):
            a,b = self.expression(node.left), self.expression(node.right)
            if type(a) is str and type(b) is str and isinstance(node.op,ast.Add):
                value = a+b
            elif type(a) in (int,float) and type(b) in (int,float):
                value = BINARY[type(node.op)](a,b)
            else:
                raise ValueError
        elif isinstance(node, ast.Compare) and len(node.ops)==1:
            value = COMPARE[type(node.ops[0])](self.expression(node.left),self.expression(node.comparators[0]))
        else:
            raise ValueError
        if (type(value) is bool or type(value) in (int,float) and abs(value)<=10**12
                or type(value) is str and len(value.encode())<=2048):
            return value
        raise ValueError

    def arguments(self, call, name):
        if not (isinstance(call,ast.Call) and isinstance(call.func,ast.Name)
                and call.func.id==name and not call.keywords and len(call.args)<=16):
            raise ValueError
        return [self.expression(arg) for arg in call.args]

    def block(self, statements):
        for stmt in statements:
            self.tick(stmt)
            if isinstance(stmt,ast.Assign) and len(stmt.targets)==1 and isinstance(stmt.targets[0],ast.Name):
                self.values[stmt.targets[0].id] = self.expression(stmt.value)
            elif isinstance(stmt,ast.Expr):
                line = " ".join(str(x) for x in self.arguments(stmt.value,"print"))+"\n"
                if len((self.output+line).encode())>4096:
                    raise ValueError
                self.output += line
            elif isinstance(stmt,ast.If):
                self.block(stmt.body if self.expression(stmt.test) else stmt.orelse)
            elif isinstance(stmt,ast.For) and isinstance(stmt.target,ast.Name) and not stmt.orelse:
                numbers = range(*self.arguments(stmt.iter,"range"))
                if len(numbers)>100:
                    raise ValueError
                for number in numbers:
                    self.values[stmt.target.id]=number
                    self.block(stmt.body)
            else:
                raise ValueError


def main():
    demo = Demo()
    try:
        data = sys.stdin.buffer.read(4097)
        if len(data)>4096:
            raise ValueError
        tree = ast.parse(data.decode("utf-8"))
        if sum(1 for _ in ast.walk(tree))>512:
            raise ValueError
        demo.block(tree.body)
        result = {"output":demo.output}
    except SyntaxError as exc:
        result = {"error":f"Confira a sintaxe na linha {exc.lineno or 1}."}
    except (ValueError,KeyError,TypeError,ArithmeticError,RecursionError):
        result = {"error":f"Linha {demo.line} fora dos limites do teste. Confira os comandos e valores."}
    print(json.dumps(result))


if __name__=="__main__":
    main()
