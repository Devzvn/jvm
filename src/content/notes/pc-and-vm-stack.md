---
title: 程序计数器与虚拟机栈
section: 运行时数据区
order: 14
description: 栈帧如何压栈出栈、-Xss 如何换算成递归深度，以及栈溢出为什么必须用 Throwable 接。
published: false
---

程序计数器是运行时数据区里最小的一个，小到只有几字节；虚拟机栈是唯一会因为“写得太深”直接抛错的一个。两者都是线程私有的，也都不参与垃圾回收，但失败方式完全不同。

本文基于 **JDK 25 LTS** 的 HotSpot。栈深度的实测数据取自本机 `java 17.0.17`（Windows x64），`-Xss` 语义在各版本间没有变化。

## 程序计数器为什么不会 OOM

规范对它的描述只有一句：当前线程正在执行的字节码指令地址。每线程一份，随线程创建和销毁。

![程序计数器：对物理 PC 寄存器的一种抽象模拟](/imgs/jvm/pc/image-20230715143308766.png)

它的名字容易引起误会：这不是 CPU 里那个物理寄存器，而是 JVM 对它的抽象模拟。

不会 OOM 的原因很朴素：**它的大小在编译期就确定了，没有“申请更多”的操作**。栈会随着调用加深压入新帧，堆会随着 `new` 扩展，而计数器永远只存一个位置。

![程序计数器存的是下一条指令的地址，由执行引擎读取](/imgs/jvm/pc/image-20230711233123497.png)

执行 native 方法时它没有值，因为 native 方法不是字节码，PC 里的“字节码偏移”对它没意义。规范允许此时 PC 为任意值，HotSpot 的做法是保持不变，native 返回后继续往下走。这也解释了一个现象：`jstack` 打印的 native 帧没有行号。

为什么必须私有？它是“当前线程执行到哪”的游标。多线程共享一个游标的话，线程切换后无法恢复各自的执行位置，多线程就成立不了。

![CPU 不停切换线程，切回来要能接着执行](/imgs/jvm/pc/image-20230711235723785.png)

`javap` 输出的字节码左边那列数字就是指令地址，也就是 PC 的取值序列：

<div class="run-result">
<p>运行结果</p>
<pre><code>0: bipush        10
2: istore_1
3: bipush        20
5: istore_2
6: iload_1
7: iload_2
8: iadd
9: istore_3
10: return</code></pre>
</div>

![字节码左侧的偏移量就是程序计数器的取值](/imgs/jvm/pc/image-20200217155128352.png)

注意 `bipush` 占两个字节，所以地址从 `0` 跳到 `2`，而 `istore_1` 只有一个字节，下一个地址就是 `3`。**PC 存的是字节偏移，不是指令序号**，这也是它为什么至少要 4 字节。

正因为每个线程都要独立维护这个游标，JVM 才给每个线程发一份：

![每个线程各自拥有程序计数器，互不干扰](/imgs/jvm/pc/image-20230712000158946.png)

> 【扩展】CPU 时间片
>
> 宏观上我们同时开着很多程序，微观上单核一次只处理一个线程的一段。让每个线程都有机会执行的办法就是切时间片：每个线程分到一个时间段，用完就换下一个。切换的频率由调度器决定，切换的代价就是保存和恢复各自的寄存器现场——其中包括程序计数器。
>
> ![时间片轮转让每个线程轮流执行](/imgs/jvm/pc/image-20230712000546497.png)

## 栈的运行方式：只有压栈和出栈

虚拟机栈里装的是栈帧，一帧对应一次方法调用。JVM 对它的操作只有两个：压栈、出栈，先进后出。

![方法与栈帧：每次调用压入一帧](/imgs/jvm/vm-stack/ch05-frames-and-method.jpg)

![虚拟机栈的概述：栈管的是方法调用](/imgs/jvm/vm-stack/image-20200219135500520-1665483335083-2-1676176450705-2.png)

一条活动线程里，同一时间只有一个活动的栈帧，叫**当前栈帧**（Current Frame）；对应的方法是**当前方法**，对应的类是**当前类**。执行引擎运行的所有字节码指令只针对当前栈帧。

![每条线程有自己的虚拟机栈，栈里是一串栈帧](/imgs/jvm/vm-stack/image-20230715171349534.png)

栈是线程私有的，随线程创建而创建、随线程结束而销毁：

![虚拟机栈的生命周期与线程一致](/imgs/jvm/vm-stack/image-20230715170116621.png)

```java
public class StackFrameTest {
    public static void main(String[] args) {
        method01();
    }

    private static int method01() {
        System.out.println("方法1的开始");
        int i = method02();
        System.out.println("方法1的结束");
        return i;
    }

    private static int method02() {
        System.out.println("方法2的开始");
        int i = method03();
        System.out.println("方法2的结束");
        return i;
    }

    private static int method03() {
        System.out.println("方法3的开始");
        int i = 30;
        System.out.println("方法3的结束");
        return i;
    }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>方法1的开始
方法2的开始
方法3的开始
方法3的结束
方法2的结束
方法1的结束</code></pre>
</div>

输出顺序就是栈结构本身：`main` 的帧在栈底，`method01` 压上去，`method02` 再压，`method03` 在最顶上。执行时只有栈顶帧有效，`method03` 返回后它被弹出，`method02` 重新成为当前帧。

![三次调用压三层栈帧，返回时逐层弹出](/imgs/jvm/vm-stack/image-20221011185921419-1676176450705-8.png)

方法退出只有两种方式：**正常返回**（执行 `return`/`ireturn`/`areturn` 等指令）和**抛出未捕获异常**。两种方式都会导致栈帧被弹出，区别是异常退出不向调用者传回返回值。

规范还要求：**不同线程的栈帧之间不允许互相引用**。一个栈帧里不可能出现指向另一个线程栈帧的指针，所以线程的栈可以独立销毁。

## 栈的大小与递归深度

虚拟机栈的容量有两个来源：

- 固定大小：线程创建时确定，用 `-Xss` 指定，默认约 1MB。
- 动态扩展：规范允许，但 HotSpot 用固定大小。

![栈的大小通过 -Xss 设置](/imgs/jvm/vm-stack/image-20200219143251648-1676176450705-5.png)

`-Xss` 是“每个线程”的栈上限，不是所有线程加起来的配额——这一点决定了后面线程数一多就出问题的原因：

![每个线程各自一份栈空间，-Xss 是单线程上限](/imgs/jvm/vm-stack/image-20221011182829955-1676176450705-6.png)

用递归把栈打满可以直接量出来：

```java
public class StackDepth {
    static int depth = 0;

    static void recurse(int a, long b, double c) {
        depth++;
        recurse(a, b, c);
    }

    public static void main(String[] args) {
        try {
            recurse(1, 2L, 3.0);
        } catch (StackOverflowError e) {
            System.out.println("max depth = " + depth);
        }
    }
}
```

同一台机器，只改 `-Xss`：

| `-Xss` | 最大深度 | 折算每帧字节（含固定开销） |
| --- | --- | --- |
| 256k | 2051 | ≈ 128 |
| 512k | 6416 | ≈ 82 |
| 1m | 14121 | ≈ 74 |
| 2m | 30629 | ≈ 68 |
| 默认（`ThreadStackSize=0`） | 14669 | ≈ 71 |

三个结论：

**容量翻倍，深度大致也翻倍。** 512k → 6416，1m → 14121，2m → 30629，后两档约 2.2 倍。不完全线性是因为栈里除递归帧外还有固定开销，`256k` 那档固定开销占比最大，所以折算值偏高。

**每帧不是“1KB 左右”，而是几十字节。** 参数是 `int`、`long`、`double`，局部变量表 6 个 slot，加上返回地址和保存的寄存器，一帧七十字节上下。如果一帧真占 1KB，1MB 栈只能递归一千层，和实测差一个数量级。

**默认值就是 1MB 量级。** `ThreadStackSize=0` 表示使用操作系统默认值，实测深度和 `-Xss1m` 只差 4%。

规范里对应两种失败：

- 固定大小的栈，请求深度超过上限 → `StackOverflowError`。
- 无法申请到足够内存（扩展失败，或创建线程时没有内存建栈）→ `OutOfMemoryError`。

## 栈溢出是 Error，不是 Exception

`StackOverflowError` 继承自 `VirtualMachineError`，属于 `Error`。写 `catch (Exception e)` 接不住，必须捕获 `Throwable` 或明确写 `StackOverflowError`：

```java
try {
    recurse(1, 2L, 3.0);
} catch (Throwable t) {          // 写 Exception 接不到
    System.out.println(t.getClass().getName());
}
```

捕获之后虚拟机仍然可用，因为栈帧在抛出时已经回退。但继续跑是有风险的：此时栈上几乎没有余量，再深一点的调用会立刻再次溢出。正确的动作只有一个——找出那个不该这么深的调用链。

`-Xss` 设得太大有副作用：**每个线程都按这个值预留**。`-Xss16m` 再开 500 个线程，光栈就占 8GB 地址空间。容器里更危险，常见启动失败是：

<div class="run-result">
<p>运行结果</p>
<pre><code>java.lang.OutOfMemoryError: unable to create native thread</code></pre>
</div>

这条报错不是堆不够，是操作系统拒绝再分配线程栈（受 `ulimit -u`、cgroup `pids.max`、地址空间限制影响）。排查顺序：先看线程数是否失控，再看 `-Xss` 是否被调大，最后看容器配额。

## 帧宽直接减少递归深度

栈帧不是等大的。同一台机器、`-Xss1m`，两个递归方法对比：

```java
static void narrow(int a) { depth++; narrow(a); }

static void wide(int a, long b, long c, long d, long e, long f,
                 long g, long h, long i, long j, long k) {
    depth++;
    wide(a, b, c, d, e, f, g, h, i, j, k);
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>narrow(1 int)           max depth = 22777
wide(1 int + 10 long)   max depth = 4356</code></pre>
</div>

多传 10 个 `long`，深度掉到五分之一。`long` 占 2 个 slot，10 个就是 20 个 slot，加上解释器保存寄存器和返回值的位置，一帧从四十多字节涨到两百多字节。

这解释了一个实际现象：**同样的递归算法，把参数从对象改成散装基本类型，反而更容易栈溢出**。传一个对象引用只占 1 个 slot，拆成 10 个字段传就要占满局部变量表。

## 虚拟线程下这套算法失效

“1MB 除以帧大小”只对平台线程成立。虚拟线程的栈是堆上的 `StackChunk`，按需增长、挂起时收缩，容量不由 `-Xss` 决定。

```java
Thread.startVirtualThread(() -> recurse(1, 2L, 3.0));
```

这段代码在 JDK 21+ 上不会因为 `-Xss` 小而更快溢出；触发点变成 chunk 链的深度上限和堆的可用空间。虚拟线程也没有把栈变成免费：挂起中的虚拟线程，栈帧仍以 `StackChunk` 的形式留在堆里，深度越大占得越多。

## 该动哪个参数

程序计数器没有可调项，唯一相关的是排查：`jstack` 里每个 Java 帧后面那行 `(StackDepth.java:7)` 就是它和行号表的产物，行号对不上通常意味着 class 文件和源码不是同一次编译。

虚拟机栈的可调项只有 `-Xss`，判断要不要调看两件事：

- **溢出是设计内的还是缺陷**。深度优先搜索、表达式解析这类递归，深度由输入决定，调大 `-Xss` 合理；业务代码出现几千层调用，通常是递归没有出口或代理层层嵌套，调参数只是把问题推后。
- **线程数 × `-Xss` 是否超出预算**。栈占的内存不在堆里，用 `-Xmx` 算不出来。

线程栈的实际占用可以用 NMT 看：`-XX:NativeMemoryTracking=summary` 启动后执行 `jcmd <pid> VM.native_memory summary`，`Thread` 那一行的 committed 就是所有线程栈合计。这个数字经常比预期大，因为它按线程数线性累加。
