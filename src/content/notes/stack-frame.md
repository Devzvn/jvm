---
title: 栈帧内部：局部变量表、操作数栈与动态链接
section: 运行时数据区
order: 15
description: 一帧里的四块内容、slot 的编号与复用、操作数栈如何执行一条加法，以及栈顶缓存技术。
published: false
---

栈帧是虚拟机里唯一“随调用生、随返回死”的数据结构。一次方法调用要用到的所有东西都在里面：参数、局部变量、中间计算结果、返回地址，以及指向常量池的引用。理解它的内部布局，才看得懂 `javap -v` 里那行 `stack=4, locals=9, args_size=4`。

本文基于 **JDK 25 LTS** 的 HotSpot。反汇编与运行结果取自本机 `javac 17.0.17`，`Code` 属性字段与指令语义在各版本间一致。

## 一帧里的五块内容

| 部分 | 作用 | 大小何时确定 |
| --- | --- | --- |
| 局部变量表 | 参数和方法体内的局部变量 | 编译期，写在 `locals` |
| 操作数栈 | 指令的输入输出中转站 | 编译期，写在 `stack` |
| 动态链接 | 指向当前方法在常量池中的引用 | 运行时填充 |
| 返回地址 | 调用者下一条指令的位置 | 运行时写入 |
| 附加信息 | 行号表、`StackMapTable` 等调试/校验数据 | 编译期或运行时 |

栈帧的大小主要由局部变量表和操作数栈决定，这两项都在编译期算好，运行时不会变。附加信息不是执行必需的，但调试和字节码校验离不开它。

![栈帧的内部结构：局部变量表、操作数栈、动态链接、返回地址](/imgs/jvm/vm-stack/ch05-frame-internal-structure.jpg)

![一帧的四个组成部分与附加信息](/imgs/jvm/vm-stack/image-20230715172232113.png)

## 局部变量表：按 slot 编号的数组

基本单位叫 slot（变量槽），32 位宽。规则只有三条：

- `boolean`、`byte`、`char`、`short`、`int`、`float`、`reference`、`returnAddress` 占 1 个 slot。
- `long`、`double` 占 2 个 slot。
- 实例方法的第 0 个 slot 固定放 `this`。

看一个最简单的加法：

```java
public void testAddOperation() {
    byte i = 15;
    int j = 8;
    int k = i + j;
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>public void testAddOperation();
  Code:
    stack=2, locals=4, args_size=1
       0: bipush        15
       2: istore_1
       3: bipush        8
       5: istore_2
       6: iload_1
       7: iload_2
       8: iadd
       9: istore_3
      10: return
  LocalVariableTable:
    Start  Length  Slot  Name   Signature
        0      11     0  this   LStackTest2;
        3       8     1     i   B
        6       5     2     j   I
       10       1     3     k   I</code></pre>
</div>

`args_size=1` 是没有显式参数，`locals=4` 是 4 个 slot，`stack=2` 是操作数栈最大深度。

![局部变量表按 slot 编号，第 0 槽是 this](/imgs/jvm/vm-stack/image-20221012103523744-1676176450705-11.png)

局部变量表第一行是 `slot 0 = this`。这解释了初学时的一个疑问：“代码里第一个变量是 `i`，为什么它落在 slot 1？”因为 slot 0 被 `this` 占了，编译器把参数和方法体内的变量从 1 开始排。静态方法没有 `this`，第一个参数就从 0 开始。

`byte i` 占 1 个 slot，虽然 `byte` 只占 8 位。规范规定 `boolean`、`byte`、`char`、`short` 在局部变量表里都按 `int` 存储，读取时再截断。所以 `i` 的签名是 `B`，但槽位宽度是 32 位。

混合宽度时槽位会跳号：

```java
static long mix(int a, long b, double c, String s) {
    int x = a + 1;
    long y = b * 2;
    return y + x + (long) c + s.length();
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>static long mix(int, long, double, java.lang.String);
  descriptor: (IJDLjava/lang/String;)J
  Code:
    stack=4, locals=9, args_size=4</code></pre>
</div>

| 变量 | slot 编号 | 占用 |
| --- | --- | --- |
| `a`（int） | 0 | 1 |
| `b`（long） | 1–2 | 2 |
| `c`（double） | 3–4 | 2 |
| `s`（reference） | 5 | 1 |
| `x`（int） | 6 | 1 |
| `y`（long） | 7–8 | 2 |

加起来 9 个。注意 `x` 落在 6 而不是 5：5 被 `s` 占了。**局部变量表按声明顺序往后排，不按类型重排**。访问一个 `long`/`double` 只需要用它的第一个索引，`lload_1` 读的就是 slot 1–2 合起来的 64 位。

换成实例方法，`this` 插到最前面：

```java
private int base = 7;

int inst(int a, long b) {
    return base + a + (int) b;
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>int inst(int, long);
  Code:
    stack=3, locals=4, args_size=3
       0: aload_0
       1: getfield      #7                  // Field base:I</code></pre>
</div>

`args_size=3`（`this` + `int` + `long`），`locals=4`。多出来的那个就是 slot 0。第一条指令 `aload_0` 把 `this` 压栈，紧接着 `getfield` 取字段——实例方法访问自己的字段，第一步永远是取 slot 0。

## 静态变量与局部变量的初始化差别

变量的分类有两套维度：

- 按数据类型：基本类型、引用类型。
- 按声明位置：成员变量、局部变量。成员变量又分类变量（`static`）和实例变量。

它们的初始化次数完全不同：

| 变量 | 默认赋值 | 显式赋值 |
| --- | --- | --- |
| 类变量 `static` | 准备阶段赋零值 | 初始化阶段执行 `<clinit>` |
| 实例变量 | 对象创建时随内存清零 | 构造器或实例代码块 |
| 局部变量 | **没有默认值** | 必须显式赋值，否则编译不通过 |

```java
void bad() {
    int i;
    System.out.println(i);   // 编译错误：可能尚未初始化变量 i
}
```

这不是虚拟机的检查，是 `javac` 的流分析。字节码层面 `istore` 和 `iload` 之间没有任何“初始化”指令。如果绕过编译器生成字节码，虚拟机不会拦你，读到的是那个槽里的残留值——可能是上一个方法留下的数字。手写字节码工具时容易出现这类问题。

还有一条和 GC 相关的结论：**局部变量表是重要的 GC 根节点**。只要局部变量表里还直接或间接引用着某个对象，这个对象就不会被回收。所以长方法里一个大对象用完之后把引用置 `null`（或缩小作用域）是有意义的——它让这个槽不再引用堆对象。

## slot 会复用

局部变量表大小编译期固定，但同一个 slot 可以被不同作用域的变量先后使用：

```java
void scoped() {
    {
        int a = 1;
        System.out.println(a);
    }
    int b = 2;
    System.out.println(b);
}
```

```text
void scoped();
  Code:
     0: iconst_1
     1: istore_1        // a 存进 slot 1
     2: getstatic     #7   // System.out
     5: iload_1
     6: invokevirtual #13  // println
     9: iconst_2
    10: istore_1        // b 也存进 slot 1
```

两次 `istore_1`，`a` 和 `b` 共用同一个槽。`a` 的作用域在大括号结束时就结束了，编译器认为这个槽可以回收。如果两个变量声明在同一层，就会是 `istore_1` 和 `istore_2`。

`locals` 取的是所有分支里的最大值，不是所有变量数之和。因此缩小变量作用域不一定能减小 `locals`，但能让后面的变量复用槽位。

![slot 的编号：按变量声明顺序占用，64 位类型占两格](/imgs/jvm/vm-stack/image-20230716151032443.png)

![slot 的重复利用：作用域结束后槽位让给下一个变量](/imgs/jvm/vm-stack/image-20221012102219688-1676176450705-12.png)

## 操作数栈：只有压和弹

操作数栈是表达式求值的工作区，方法刚开始执行时是空的。每个元素可以存任意 Java 数据类型，32 位占 1 个单位，64 位占 2 个。

它**不支持索引访问**，只能 push/pop。这也是“基于栈的指令集”得名的原因：指令的操作数隐含在栈顶，所以指令本身很紧凑（很多是零地址指令），代价是完成一件事需要更多条指令、更多次内存读写。

![操作数栈：只能压栈和弹栈，不能按下标访问](/imgs/jvm/vm-stack/image-20230715173224451.png)

把 `testAddOperation` 的执行过程画出来：

```text
0: bipush 15      栈: [15]
2: istore_1       栈: []          局部变量表: slot1 = 15
3: bipush 8       栈: [8]
5: istore_2       栈: []          局部变量表: slot2 = 8
6: iload_1        栈: [15]
7: iload_2        栈: [15, 8]
8: iadd           栈: [23]        弹出两个，压入和
9: istore_3       栈: []          slot3 = 23
10: return
```

`stack=2` 就是这么来的：最深的时候栈上有两个元素（`15` 和 `8`）。`mix` 那个例子里最大深度 4，是因为 `lload_1`（2 个单位）+ `ldc2_w 2L`（2 个单位）。

把这几步画成图，揣摩一下每一步栈和局部变量表各变成什么样：

![bipush 15 把常量压栈](/imgs/jvm/vm-stack/image-20230716154643769.png)

![istore_1 把栈顶存进局部变量表的 slot 1](/imgs/jvm/vm-stack/image-20230716154807535.png)

![bipush 8 压入第二个操作数](/imgs/jvm/vm-stack/image-20230716154852431.png)

![istore_2 存入 slot 2，栈清空](/imgs/jvm/vm-stack/image-20230716155207130.png)

两条 `iload` 把两个变量重新压回栈顶，此时栈深达到 2，就是 `stack=2` 的由来：

![iload_1、iload_2 依次把两个变量压栈](/imgs/jvm/vm-stack/image-20230716155107600.png)

![iadd 弹出栈顶两个值，把和压回去](/imgs/jvm/vm-stack/image-20230716155241154.png)

![istore_3 把结果写入 slot 3](/imgs/jvm/vm-stack/image-20230716155337606.png)

![执行完毕，操作数栈为空，局部变量表留下三个值](/imgs/jvm/vm-stack/image-20230716155400085.png)

![同一段代码的完整执行轨迹对照](/imgs/jvm/vm-stack/image-20221012105417842-1676176450706-23.png)

### i++ 和 ++i 在字节码里有区别

“从字节码角度看 `i++` 和 `++i` 没有区别”这个说法流传很广，但它不对。实测：

```java
void postfix() {
    int i = 0;
    int j = i++;
    int k = ++i;
}
```

```text
0: iconst_0
1: istore_1          // i = 0
2: iload_1           // 先把 i 的值压栈
3: iinc      1, 1    // 再把 i 自增 1
6: istore_2          // j = 栈里的旧值 0
7: iinc      1, 1    // 先自增
10: iload_1          // 再取值
11: istore_3         // k = 2
```

`i++` 是 `iload` 在前、`iinc` 在后；`++i` 是 `iinc` 在前、`iload` 在后。顺序不同，`j` 和 `k` 的值就不同。差值不是“没有区别”，而是**取值和自增的先后**：

- `j = i++` → j 得到 0，i 变 1
- `k = ++i` → i 先变 2，k 得到 2（接着上面的 i = 1 继续算）

## 栈顶缓存技术

基于栈的指令集有个固有代价：操作数存在内存里，一条加法要先把两个值压栈、再弹出、再压回结果，三次内存访问。指令越密，这个开销越明显。

HotSpot 的对策叫**栈顶缓存**（Top of Stack Caching，TOSCA）：把操作数栈顶的元素直接缓存在物理 CPU 寄存器里，需要时从寄存器取，减少对内存的读写次数。解释器里每个字节码的处理函数都按“栈顶值在寄存器中”的假设写，只有栈顶被替换时才写回内存。

这也解释了为什么“解释执行很慢”这个判断要加限定：慢是相对于 JIT 编译后的机器码，而不是相对于朴素地逐条读写内存。栈顶缓存把解释器的性能拉近了寄存器机器一个档次。

JIT 编译之后这套机制就不重要了：编译器直接把局部变量和中间值分配到寄存器，栈只作为溢出槽存在。

## 动态链接

栈帧里保存着一个指向**运行时常量池中当前方法引用**的指针，这就是动态链接。它让方法在运行时能把自己的符号引用解析成直接引用。

![栈帧中的动态链接指向运行时常量池](/imgs/jvm/vm-stack/ch05-frame-internal-structure-2.jpg)

![动态链接：符号引用在运行时解析为直接引用](/imgs/jvm/vm-stack/image-20230715170319809.png)

- 能静态解析的（静态方法、私有方法、构造器、父类方法），解析阶段就换成直接引用。
- 不能确定的（虚方法），首次调用时走一遍分派逻辑，结果缓存进常量池条目，后续调用直接命中。

所以“每次虚方法调用都要查表”不准确：**第一次查，之后走缓存**。缓存失效发生在类被卸载、或 `invokeinterface` 遇到新的实现类时。

## 返回地址与异常表

方法有两种退出方式：

**正常返回**。返回地址是调用者 PC 的下一条指令，由被调用方在 `return`/`ireturn`/`lreturn`/`areturn` 时压回调用者栈。

![方法返回地址：回到调用者的下一条指令](/imgs/jvm/vm-stack/image-20230715173712751.png)

返回指令按返回类型区分：

| 指令 | 返回类型 |
| --- | --- |
| `ireturn` | boolean、byte、char、short、int |
| `lreturn` | long |
| `freturn` | float |
| `dreturn` | double |
| `areturn` | 引用 |
| `return` | void、构造器、类/接口初始化方法 |

**异常返回**。返回地址不由栈帧保存，而是查当前方法的**异常表**：

<div class="run-result">
<p>运行结果</p>
<pre><code>Exception table:
   from    to  target type
       0     8    11   Class java/lang/Exception</code></pre>
</div>

意思是 `[0, 8)` 这段指令内抛出 `Exception`，跳到偏移 11 继续执行。没匹配到就抛给调用者，调用者的异常表继续查。

`finally` 在字节码层面不是一条指令，而是编译器把代码块复制到正常路径和异常路径两处。这解释了一个现象：`finally` 里有 `return` 会覆盖 `try` 里的返回值，因为它是最后执行的那份复制。

## 帧大小决定栈深度

帧越大，同样的 `-Xss` 能容纳的调用越少。同一台机器、`-Xss1m`：

| 方法签名 | 实测最大深度 |
| --- | --- |
| `narrow(int)` | 22777 |
| `recurse(int, long, double)` | 14121 |
| `wide(int, long × 10)` | 4356 |

参数从 1 个 `int` 涨到 1 个 `int` 加 10 个 `long`，槽位从 1 涨到 21，深度掉到五分之一。**决定深度的是帧的字节数，不是方法的“逻辑复杂度”**。

这些数字来自解释执行的帧。JIT 编译后的帧布局完全不同——局部变量尽量放进寄存器，帧里只留溢出槽。所以同一个方法在冷、热两个阶段能递归的深度可能不一样，递归边界测试的深度值不总是稳定的。

## 观察栈帧的手段

`javap -v` 给的是静态结构，运行时想看真实帧要看别的：

- `jstack <pid>`：抓取所有线程的 Java 帧，能看到方法名、行号、状态。
- `jcmd <pid> Thread.print -l`：等价于 `jstack -l`，额外打印锁信息。
- `-XX:+PrintFlagsFinal | grep Stack`：看 `ThreadStackSize` 是否被改过。
- 递归深度：只能自己插计数器，没有现成参数能告诉你“还能递归几层”。

栈帧是调试和性能分析的基本单位：局部变量表决定帧多大，操作数栈决定指令怎么编排，动态链接决定调用怎么解析。
