---
title: 方法调用：解析、分派与虚方法表
section: 运行时数据区
order: 16
description: 早期绑定与晚期绑定、非虚方法与虚方法、重载与重写、vtable 与 invokedynamic 的完整链条。
published: false
---

Java 的方法调用有两套规则在同时工作：编译器按**静态类型**选方法版本，虚拟机按**实际类型**选方法实现。前者在编译期就写进字节码，后者要等到运行时查表。分不清这两层，就没法解释“为什么重载在编译期就决定了、重写却在运行期才生效”。

本文基于 **JDK 25 LTS** 的 HotSpot。运行结果与反汇编取自本机 `javac 17.0.17`，调用指令与分派规则未变。

## 链接与绑定

两个术语经常混用，这里分开：

**链接**指把符号引用换成直接引用的过程。

- **静态链接**：目标方法在编译期可知、运行期不变，加载时就能换。
- **动态链接**：目标方法编译期无法确定，只能在运行期按实际类型换。

**绑定**指方法、字段或类与具体实现建立关联的动作，只发生一次。

- **早期绑定**：编译期可知，用静态链接完成。
- **晚期绑定**：运行期按实际类型绑定，对应动态链接。

面向对象语言只要有多态，就必然同时存在这两种绑定。Java 里**任何一个普通方法都具备虚函数特性**（相当于 C++ 的 `virtual`），不想让它有虚函数特性就加 `final`。

## 五条调用指令与两类方法

```java
public class Dispatch {
    interface Greeter { String hi(); }

    static class Base {
        String name = "base";
        String greet() { return "base.greet"; }
        final String fixed() { return "base.fixed"; }
        static String stat() { return "base.stat"; }
    }

    static class Sub extends Base {
        String name = "sub";
        @Override String greet() { return "sub.greet"; }
    }

    static void pick(Object o) { System.out.println("pick(Object)"); }
    static void pick(String s) { System.out.println("pick(String)"); }

    public static void main(String[] args) {
        Base b = new Sub();
        System.out.println(b.greet());
        System.out.println(b.fixed());
        System.out.println(Base.stat());
        System.out.println(b.name);

        Greeter g = () -> "lambda.greet";
        System.out.println(g.hi());

        Object o = "str";
        pick(o);
        pick("str");
    }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>virtual   -&gt; sub.greet
final     -&gt; base.fixed
static    -&gt; base.stat
field     -&gt; base
interface -&gt; lambda.greet
pick(Object)
pick(String)</code></pre>
</div>

对应的字节码：

<div class="run-result">
<p>运行结果</p>
<pre><code>12: invokevirtual #26    // Method Dispatch$Base.greet:()Ljava/lang/String;
27: invokevirtual #36    // Method Dispatch$Base.fixed:()Ljava/lang/String;
41: invokestatic  #40    // Method Dispatch$Base.stat:()Ljava/lang/String;
56: getfield      #44    // Field Dispatch$Base.name:Ljava/lang/String;
77: invokeinterface #53, 1  // InterfaceMethod Dispatch$Greeter.hi:()Ljava/lang/String;
94: invokestatic  #60    // Method pick:(Ljava/lang/Object;)V
99: invokestatic  #66    // Method pick:(Ljava/lang/String;)V</code></pre>
</div>

五条指令：

| 指令 | 用于 | 何时确定版本 |
| --- | --- | --- |
| `invokestatic` | 静态方法 | 解析阶段，唯一 |
| `invokespecial` | 构造器、私有方法、`super.` 调用 | 解析阶段，唯一 |
| `invokevirtual` | 普通实例方法 | 运行时按实际类型 |
| `invokeinterface` | 接口方法 | 运行时按实际类型 |
| `invokedynamic` | 由引导方法决定 | 首次调用时绑定 |

**非虚方法**：静态方法、私有方法、`final` 方法、实例构造器、父类方法。它们在类加载的解析阶段就能确定版本，运行时不会变。

**虚方法**：其余方法。`final` 方法是个特例——字节码里它仍然表示为 `invokevirtual`，但它不能被覆盖，所以语义上按非虚方法处理。

`invokestatic`、`invokespecial` 只能调非虚方法；`invokevirtual`、`invokeinterface` 调虚方法（`final` 除外）。

## 静态分派：重载在编译期就定了

`pick(o)` 和 `pick("str")` 源码里只差变量的声明类型，字节码里是两个不同的常量池条目：

<div class="run-result">
<p>运行结果</p>
<pre><code>94: invokestatic  #60    // Method pick:(Ljava/lang/Object;)V
99: invokestatic  #66    // Method pick:(Ljava/lang/String;)V</code></pre>
</div>

`o` 的声明类型是 `Object`，运行时值是 `String`，但编译器只看声明类型，所以选 `pick(Object)`。这就是**静态分派**：依据是静态类型，发生在编译期。

```text
pick(Object)   ← Object o = "str"; pick(o);
pick(String)   ← pick("str");
```

后果是：**给重载方法加一个更具体的版本，可能改变已有代码的行为**。原来调 `pick(Object)` 的地方，如果参数表达式变成 `String`，就换成 `pick(String)`。重载在二进制兼容性上比重写脆弱。

## 动态分派：重写看实际类型

`b.greet()` 的字节码是 `invokevirtual Dispatch$Base.greet`，常量池记录的是**声明类型 Base**，输出却是 `sub.greet`。

虚拟机的查找过程（也就是“方法重写的本质”）：

1. 取操作数栈顶对象的实际类型，记作 C（这里是 `Sub`）。
2. 在 C 中找名称和描述符都匹配的方法，找到就做访问权限校验：通过则返回直接引用，不通过抛 `IllegalAccessError`。
3. 找不到就按继承关系从下往上找父类，重复第 2 步。
4. 始终找不到，抛 `AbstractMethodError`。

两个错误的区别：`IllegalAccessError` 是权限不够（通常是类发生了不兼容的改动，比如把 `public` 改成 `private` 后没重新编译调用方）；`AbstractMethodError` 是抽象方法没有实现（常见于接口新增方法但实现类没重编）。

### 虚方法表

如果每次都按上面的步骤搜索元数据，动态分派会很慢。HotSpot 的做法是给每个类建一张**虚方法表**（vtable），用下标访问代替查找。

表在**类加载的链接阶段**创建并初始化，槽位按父类顺序排，子类重写某个方法就覆盖同一个槽位：

```text
Base 的 vtable:        Sub 的 vtable:
  [0] Object.toString    [0] Object.toString
  [1] Base.greet    →    [1] Sub.greet      ← 同一槽位被覆盖
  [2] Object.hashCode    [2] Object.hashCode
```

调用时一次数组下标访问即可。非虚方法不进 vtable。

![虚方法表：子类重写方法覆盖父类同一槽位](/imgs/jvm/vm-stack/image-20200220221801484-1665557253140-76-1676176450706-26.png)

`invokeinterface` 麻烦一些：一个类可以实现多个接口，接口方法的编号无法统一，所以 HotSpot 用接口方法表（itable）加搜索，并在调用点做类型缓存（inline cache）——同一调用点如果总是同一个实现类，第二次直接命中。这也解释了为什么“单实现”的接口调用几乎和虚调用一样快。

## `final` 方法为什么还走 invokevirtual

`b.fixed()` 的字节码是 `invokevirtual`。`final` 只说明它不能被覆盖，不改变指令选择规则。虚拟机知道它不会变，JIT 可以把它当非虚调用优化（去虚化）；但在解释执行阶段，查表动作仍可能发生。

“`final` 方法调用不查表”这个说法只对 JIT 编译后的代码成立。

## 字段是静态绑定

`b.name` 输出 `base`，不是 `sub`：

<div class="run-result">
<p>运行结果</p>
<pre><code>56: getfield  #44    // Field Dispatch$Base.name:Ljava/lang/String;</code></pre>
</div>

常量池里写死了 `Base.name`。**字段访问在编译期就确定是哪个类的字段**，运行时不会按实际类型找同名字段。子类声明同名字段叫“隐藏”（hiding），不是重写。

如果字段访问也走虚分派，每次读字段都要带类型检查，代价太大。这也是 Java 里少数“看起来像多态其实不是”的地方。

## invokedynamic 与动态类型语言

前四条指令的解析规则固定在虚拟机内部，`invokedynamic` 把这件事交给用户代码——具体说是**引导方法**（bootstrap method）。

这个指令的来历要交代清楚：它在 **Java 7** 加入，目的是支持运行在 JVM 上的**动态类型语言**（如 JRuby、Groovy）。Java 7 本身没有语法能直接生成它，得用 ASM 之类的字节码工具；**Java 8 的 lambda** 才让 `javac` 开始直接生成 `invokedynamic`。字符串拼接从 JDK 9 起也改用它。

静态类型语言和动态类型语言的区别在于类型检查发生在编译期还是运行期：

- 静态类型语言判断**变量自身**的类型。`String info = "x";` 编译期就检查。
- 动态类型语言判断**变量值**的类型，变量本身没有类型。`var name = "x"; name = 10;` 运行时才检查。

`invokedynamic` 让 JVM 能在字节码层面表达“调用目标由运行期决定”，而不必把整条链路都写死。这也是它能服务动态语言的原因。

### 调用点与 CallSite

第一次执行到某个 `invokedynamic` 时：

1. 查常量池里的 `InvokeDynamic` 条目，拿到引导方法引用和静态参数。
2. 调用引导方法，它返回一个 `CallSite`。
3. `CallSite` 里的 `MethodHandle` 就是真正的目标，之后每次调用直接走它。

| 实现 | 特点 | 典型用途 |
| --- | --- | --- |
| `ConstantCallSite` | 目标永不改变，可被 JIT 内联 | lambda、字符串拼接 |
| `MutableCallSite` | 目标可换，所有调用点可见 | 动态语言 |
| `VolatileCallSite` | 目标可换，带 volatile 语义 | 需要强可见性时 |

lambda 的引导方法是 `LambdaMetafactory.metafactory`，字符串拼接的是 `StringConcatFactory.makeConcatWithConstants`。两者都返回 `ConstantCallSite`，所以 JIT 能把调用点内联成直接调用。

这也解释了一个现象：**第一次执行到 lambda 的调用点会慢一点**，因为要跑引导方法、生成 `CallSite`。之后的调用不再付这个成本。

## 分派规则速查

| 场景 | 依据 | 时机 | 指令 |
| --- | --- | --- | --- |
| 重载（同名不同参） | 变量静态类型 | 编译期 | 五条皆可 |
| 重写（子类覆盖） | 对象实际类型 | 运行期 | `invokevirtual` / `invokeinterface` |
| 字段同名 | 变量静态类型 | 编译期 | `getfield` / `putfield` |
| `static` 方法 | 声明类型 | 编译期 | `invokestatic` |
| 私有 / 构造器 / `super.` | 声明类型 | 编译期 | `invokespecial` |
| lambda / 字符串拼接 | 引导方法返回的 `CallSite` | 首次调用 | `invokedynamic` |

先判断方法能不能被覆盖，再看变量声明类型和实际类型是否一致。两者指向同一个类时，静态分派和动态分派的结果没有区别，这也是日常代码很少踩坑的原因。
