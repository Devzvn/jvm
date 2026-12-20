---
title: javap 实战：把一个方法从头读到尾
section: 类文件与字节码
order: 7
description: 用 javap 的四个选项，逐方法读反汇编，并绕开五个最常见误读。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot。示例取自本机 `javac 17.0.17` 编译的 `BytecodeTour`，JDK 25 下结构相同。

## 先把工具用对

`javap` 是 JDK 自带的类文件阅读器，不需要装任何东西。日常只用四个选项：

| 选项 | 输出 | 什么时候用 |
| --- | --- | --- |
| `-c` | 反汇编 `Code` 属性 | 看方法做了什么，最常用 |
| `-p` | 包含 private 成员 | 看 lambda 生成的私有方法、私有字段 |
| `-v` | 全部内容：常量池、标志、属性 | 追 `invokedynamic`、看版本号 |
| `-s` | 打印描述符 | 确认签名与被擦除的泛型 |
| `-l` | 行号表与局部变量表 | 对不上源码行时 |

`-c` 不带 `-p` 时看不到私有成员，而 lambda 的方法体恰恰是私有静态方法。所以读现代 Java 代码，实际起手就是 `javap -c -p`。

## javap 到底能看出什么

自己分析类文件结构太麻烦，Oracle 提供了 `javap`。它的作用是根据 Class 字节码文件，**反解析出当前类对应的 Code 区（字节码指令）、局部变量表、异常表和代码行偏移量映射表、常量池等信息**。

通过局部变量表，可以查看局部变量的作用域范围、所在槽位，甚至能看到槽位复用。

通过反编译生成的汇编代码，可以深入理解 Java 代码的工作机制。比如 `i++` 这行代码实际运行时是先获取变量 i 的值，然后把值加 1，最后把加 1 后的值赋回变量——这个过程在字节码里是三条指令，而源码里看不出来。

## javac -g：为什么你的堆栈没有行号

`javap` 能解析出的信息里，有些**需要编译时指定参数才会生成**：局部变量表、指令和代码行的偏移映射、常量池中方法的参数名称等。

直接 `javac xx.java`，不会生成局部变量表等信息；用 `javac -g xx.java` 才会生成全部相关信息。Eclipse 和 IDEA 默认在编译时就会生成局部变量表、行号映射，所以你平时不会遇到这个问题。

一旦线上用 `-g:none` 打包，异常栈里就只有 `Unknown Source`——查不到行号时，先看编译参数，不要先怀疑反编译工具。

## javap 的用法

格式是 `javap <options> <classes>`，`classes` 就是你要反编译的类文件。命令行直接输入 `javap` 或 `javap -help` 可以看到全部选项：

![javap 的选项](/imgs/jvm/class-file/v2-2c6d2cf51fd70ccda6805dc3254b9ac0_720w.jpg)

最常用的是 `-v`、`-l`、`-c` 三个：

- `javap -l` 输出行号和本地变量表信息。
- `javap -c` 对当前 Class 字节码反编译生成汇编代码。
- `javap -v classxx` 除了包含 `-c` 的内容，还会输出行号、局部变量表、常量池等信息。

![javap 输出示例](/imgs/jvm/class-file/image-20201206202532617.png)

## 第一步：看轮廓

```bash
javac BytecodeTour.java
javap -c -p BytecodeTour.class
```

开头几行是类声明和字段，接着是构造器，然后是方法。先别急着逐条读，先数一遍有几个方法、有没有不认识的名字：

<div class="run-result">
<p>运行结果</p>
<pre><code>public class BytecodeTour {
  private int counter;

  public BytecodeTour();
  public int sum(java.util.List&lt;java.lang.Integer&gt;);
  public java.lang.String greet(java.lang.String);
  public java.util.function.Function&lt;java.lang.Integer, java.lang.Integer&gt; doubler();
  public int safeDivide(int, int);
  public synchronized void inc();
  public int pick(int);
  private static java.lang.Integer lambda$doubler$0(java.lang.Integer);
}</code></pre>
</div>

源码里写了 8 个方法（含隐式构造器），这里有 8 个。多出来的 `lambda$doubler$0` 是编译器生成的，名字格式固定：`lambda$<外围方法名>$<序号>`。看到这种名字，就知道某个 lambda 落地成了静态方法。

## 第二步：从最短的方法开始

构造器永远是同一个模板，拿来熟悉栈的读法最合适：

<div class="run-result">
<p>运行结果</p>
<pre><code>public BytecodeTour();
   0: aload_0
   1: invokespecial #1    // Method java/lang/Object."&lt;init&gt;":()V
   4: return</code></pre>
</div>

`aload_0` 把槽位 0 的 `this` 压栈，`invokespecial` 用它调用父类构造器。实例方法的槽位 0 永远是 `this`，这就是为什么局部变量从 1 开始编号。静态方法没有 `this`，槽位就从 0 开始——`Fold.f()` 里 `istore_0` 存的正是那个局部变量 `i`。

这条规律在核对"某个槽位是什么"时非常有用，比翻 `LocalVariableTable` 快。

## 第三步：一条 invokedynamic 要看三个地方

`greet` 只有三行字节码：

<div class="run-result">
<p>运行结果</p>
<pre><code>public java.lang.String greet(java.lang.String);
   0: aload_1
   1: invokedynamic #29,  0    // InvokeDynamic #0:makeConcatWithConstants:(Ljava/lang/String;)Ljava/lang/String;
   6: areturn</code></pre>
</div>

`#29` 是常量池下标，后面的 `0` 是引导方法表下标。要弄清楚它到底调什么，得去 `javap -v` 里查两处：

<div class="run-result">
<p>运行结果</p>
<pre><code>  #29 = InvokeDynamic      #0:#30         // #0:makeConcatWithConstants:(Ljava/lang/String;)Ljava/lang/String;
  #30 = NameAndType        #31:#32        // makeConcatWithConstants:(Ljava/lang/String;)Ljava/lang/String;
  #31 = Utf8               makeConcatWithConstants
  #32 = Utf8               (Ljava/lang/String;)Ljava/lang/String;</code></pre>
</div>

<div class="run-result">
<p>运行结果</p>
<pre><code>BootstrapMethods:
  0: #69 REF_invokeStatic java/lang/invoke/StringConcatFactory.makeConcatWithConstants:(...)
    Method arguments:
      #75 hello, \u0001</code></pre>
</div>

把这几处串起来，结论才完整：调用点由 `StringConcatFactory.makeConcatWithConstants` 引导，方法类型是"一个 `String` 参数、返回 `String`"，配方是字面量 `hello, ` 加一个占位符 `\u0001`。

配方里带字面量，是 JDK 9 之后拼接方案的一个改进：常量部分不再需要每次运行时拼，直接编进配方，运行时只负责插入变量。所以在 JDK 25 上读 `"a" + x + "b"`，`BootstrapMethods` 里能看到 `a\u0001b` 这样的字符串——**拼接点越多，配方越长，但字面量始终只存一份**。

这种"`-c` 看到下标 → `-v` 查常量池 → 再看 `BootstrapMethods`"的三步走，是读所有 `invokedynamic` 的固定流程。lambda 也一样：

<div class="run-result">
<p>运行结果</p>
<pre><code>1: invokedynamic #33,  0    // InvokeDynamic #1:apply:()Ljava/util/function/Function;</code></pre>
</div>

`#1` 号引导方法指向 `LambdaMetafactory.metafactory`，它的参数表把"接口方法"和"实现方法"接了起来：

<div class="run-result">
<p>运行结果</p>
<pre><code>  1: #77 REF_invokeStatic java/lang/invoke/LambdaMetafactory.metafactory:(...)
    Method arguments:
      #84 (Ljava/lang/Object;)Ljava/lang/Object;
      #86 REF_invokeStatic BytecodeTour.lambda$doubler$0:(Ljava/lang/Integer;)Ljava/lang/Integer;
      #89 (Ljava/lang/Integer;)Ljava/lang/Integer;</code></pre>
</div>

三个参数分别是：`Function.apply` 擦除后的签名 `(Object)Object`、真正的实现方法 `lambda$doubler$0`、实例化后的签名 `(Integer)Integer`。`Function<Integer,Integer>` 的泛型在第二、三个参数里留下痕迹，而接口本身只有一个 `apply`。这也是为什么 lambda 不生成内部类：它只需要一个方法句柄加三条签名，剩下的交给 `LambdaMetafactory` 在运行时生成调用点。

## 第四步：看懂循环里的隐性开销

`sum` 是 for-each 加泛型，读它主要看三件事：迭代器、检查转换、拆箱。

<div class="run-result">
<p>运行结果</p>
<pre><code> 2: aload_1
 3: invokeinterface #7,  1    // List.iterator()
 8: astore_3
 9: aload_3
10: invokeinterface #13, 1    // Iterator.hasNext()
15: ifeq          40
18: aload_3
19: invokeinterface #19, 1    // Iterator.next()
24: checkcast     #23        // Integer
27: invokevirtual #25        // Integer.intValue()
30: istore        4
32: iload_2
33: iload         4
35: iadd
36: istore_2
37: goto          9
40: iload_2
41: ireturn</code></pre>
</div>

三个 `invokeinterface` 每次迭代都要走接口分派，`checkcast` 和 `intValue` 是泛型与自动装箱的代价。这段代码在任何 JVM 上都不会因为"看起来简单"而变快，除非 JIT 把这一串内联掉——而能不能内联，取决于 `ArrayList$Itr.hasNext` 这类实现是否在编译时可见。

顺带一个读法细节：`istore 4`、`iload 4` 带操作数，`iload_2` 不带。索引 0–3 有专用短指令，4 以上只能用完整形式，所以同一个方法里两种写法会混着出现。这不是编译器不一致，是编码压缩。

## 第五步：异常表要横着读

`safeDivide` 的字节码只有七条，真正的信息在下面的表里：

<div class="run-result">
<p>运行结果</p>
<pre><code>public int safeDivide(int, int);
   0: iload_1
   1: iload_2
   2: idiv
   3: ireturn
   4: astore_3
   5: iconst_m1
   6: ireturn
Exception table:
   from    to  target type
       0     3     4   Class java/lang/ArithmeticException</code></pre>
</div>

`from 0 to 3` 是左闭右开：偏移 0、1、2 在保护范围内，3 的 `ireturn` 不在。范围里抛出 `ArithmeticException`，控制流跳到 `target 4`，异常对象被压栈，所以 4 处第一条就是 `astore_3`。

这段代码里没有 `athrow`——因为 catch 块没有重新抛出。如果你在 catch 里 `throw e;`，就会看到 `aload_3` 加 `athrow`。

## 第六步：synchronized 可能根本没有指令

`inc()` 的字节码里找不到 `monitorenter`：

<div class="run-result">
<p>运行结果</p>
<pre><code>public synchronized void inc();
   0: aload_0
   1: dup
   2: getfield      #39    // Field counter:I
   5: iconst_1
   6: iadd
   7: putfield      #39    // Field counter:I
  10: return</code></pre>
</div>

锁在访问标志里，`javap -v` 显示 `flags: (0x0021) ACC_PUBLIC, ACC_SYNCHRONIZED`。只有 `synchronized (obj) {}` 这种代码块才会生成 `monitorenter` / `monitorexit`。

这里的 `dup` 值得单独看：`getfield` 需要一份 `this`，`putfield` 也需要一份，所以先复制。字段自增不是原子的，`counter++` 实际上由四条指令组成，多线程下会丢更新——这也是 `AtomicInteger` 存在的原因，与字节码无关，但读到这里正好能解释清楚。

## 第七步：switch 选了哪条指令

<div class="run-result">
<p>运行结果</p>
<pre><code>   1: lookupswitch  { // 2
                 1: 28
                 2: 31
           default: 34
       }</code></pre>
</div>

case 只有 1 和 2，编译器给的是 `lookupswitch` 而不是 `tableswitch`。判据是"密集度"：`tableswitch` 的表要覆盖最小值到最大值之间的每一个整数，空洞也要占一格；case 值拉得越开，浪费越大，超过阈值就换成有序查找。

所以"case 少就用 lookupswitch"也不对，1、2、3 这种连续值在小规模下仍可能用 `tableswitch`。判断依据藏在编译器的启发式里，读字节码时看到哪个就用哪个，别拿源码猜。

## 完整示例：一个类看全常量池、标志、字段、方法

前面拆的是单个方法，实际排查时常需要一次看清一个类的全貌。下面这个类包含各种修饰符、静态块、实例块、重载构造器：

```java
package com.atguigu.java1;

public class JavapTest {
    private int num;
    boolean flag;
    protected char gender;
    public String info;

    public static final int COUNTS = 1;
    static {
        String url = "www.atguigu.com";
    }
    {
        info = "java";
    }
    public JavapTest() {}
    private JavapTest(boolean flag) {
        this.flag = flag;
    }
    private void methodPrivate() {}
    int getNum(int i) {
        return num + i;
    }
    protected char showGender() {
        return gender;
    }
    public void showInfo() {
        int i = 10;
        System.out.println(info + i);
    }
}
```

`javap -v` 的输出按"版本 → 常量池 → 访问标志 → 字段 → 方法 → 属性"排列。以下几张是完整输出按段落拆开的样子，对照前面讲的八段结构看：

![常量池段](/imgs/jvm/class-file/image-20201206202738250.png)

![字段段](/imgs/jvm/class-file/image-20201206202931672.png)

![方法段](/imgs/jvm/class-file/image-20201206202909952.png)

![Code 属性](/imgs/jvm/class-file/image-20201206203009357.png)

![静态块的 clinit](/imgs/jvm/class-file/image-20201206203044856.png)

![实例块的 init](/imgs/jvm/class-file/image-20201206203143519.png)

![行号与局部变量表](/imgs/jvm/class-file/image-20201206203223303.png)

![属性表尾部](/imgs/jvm/class-file/image-20201206203250118.png)

从这个例子里能读出几件源码里看不到的事：

- `COUNTS` 是 `static final int`，编译期常量，**连字段都不会出现在类里**（如果它不被任何代码引用），或者只留一个 `ConstantValue` 属性。
- 静态块 `{ String url = "..." }` 里的 `url` 是局部变量，编译进 `<clinit>`，运行完就没了，**不是类变量**。
- 实例块 `{ info = "java"; }` 被合并进每个构造器的开头，所以两个构造器里都有这段赋值。
- `private JavapTest(boolean)` 让编译器不再生成默认构造器，但两个构造器的 `this()` 调用链要自己维护。

`javap` 的总结是：**可以查看一个类反汇编得到的版本号、常量池、访问标识、变量表、指令代码行号表等信息，但不显式类索引、父类索引、接口索引集合、`<clinit>`、`<init>` 等结构**（这些只在二进制里按偏移读，`javap` 不直接打印成表格）。

一个方法的执行，通常涉及这几块内存：Java 栈中的局部变量表和操作数栈、Java 堆中通过对象地址引用操作的对象、常量池。帧数据区和方法区剩余部分在测试中没有显示出来。

## 五个常见误读

**一、`2 + 3` 在字节码里是 `iconst_5`。** 常量折叠在前端编译就做完了：

<div class="run-result">
<p>运行结果</p>
<pre><code>0: iconst_5
1: istore_0
2: iload_0
3: ireturn</code></pre>
</div>

源码里的两个 `iconst` 和一条 `iadd` 根本不会出现。想验证"编译器做了什么优化"，先确认这个优化不是在 `javac` 阶段就已经完成。

**二、`return` 指令不等于 `return` 语句。** void 方法的结尾一定有 `return`，即使源码里没写。反过来，`ireturn`、`areturn` 才是带返回值的返回。

**三、`invokevirtual` 不等于"一定查虚方法表"。** 字节码层面它是虚调用，但 JIT 编译时可以基于类型剖面做去虚化，甚至完全内联。字节码说明"语义上允许分派"，不说明"运行时真的分派了"。拿字节码论证性能，只能论证到指令这一层。

**四、`StringBuilder` 的消失是版本问题。** JDK 8 的拼接是 `new StringBuilder`，JDK 9 起换成 `invokedynamic`。看到别人的文章写 `StringBuilder`，先看它讲的是哪个版本。

**五、行号不在 `-c` 的输出里。** 异常栈里的 `at Foo.bar(Foo.java:12)` 来自 `LineNumberTable`，要看它得加 `-l`。`-g:none` 编译的类没有这张表，堆栈里只会显示 `Unknown Source`。

## 这套流程能用来做什么

三个高频用途：

- **验证语法糖**：`for-each`、自动装箱、lambda、字符串拼接、内部类访问私有成员，到底编译成了什么，一次 `javap -c -p` 就有答案，不用猜。
- **对版本差异**：同一个文件用两个 JDK 各编一次，`javap` 输出并排看，比读 JEP 文档更直观。
- **读第三方库的行为**：jar 里没有源码时（或源码和 class 不一致时），反汇编是唯一的事实来源。`javap -c -p -cp lib.jar com.Foo` 可以直接读 jar 内的类。

## 这一篇的结论

- 起手用 `javap -c -p`，看轮廓再逐方法读；`-v` 负责常量池与属性，`-l` 负责行号。
- 局部变量表和行号表要 `javac -g` 才生成，默认不带；线上看到 `Unknown Source` 先查编译参数。
- `invokedynamic` 要三处对照：指令里的下标、常量池里的条目、`BootstrapMethods` 里的配方。
- 槽位 0 在实例方法是 `this`，在静态方法是第一个局部变量。
- 异常靠异常表而非指令块；`synchronized` 修饰方法时只有标志位。
- 常量折叠、字符串拼接、lambda 的实现方式都随版本变化，读之前先确认版本。
