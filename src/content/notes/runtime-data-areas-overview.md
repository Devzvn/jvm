---
title: 运行时数据区：五块区域与线程模型
section: 运行时数据区
order: 13
description: 程序计数器、虚拟机栈、本地方法栈、堆、方法区各放什么，谁私有谁共享，各自的 OOM 长什么样。
published: false
---

一个方法正在执行时，虚拟机手上同时要握住四样东西：执行到哪条指令了、这次调用用到的参数和临时值放在哪、对象本身在哪、这个类的结构信息在哪。四样东西的生命周期不一样——有的随一次方法调用结束就消失，有的要活到进程退出。运行时数据区的划分，本质上就是按生命周期把内存切成几块。

本文基于 **JDK 25 LTS** 的 HotSpot。文中实测输出取自本机 `java 17.0.17`，涉及版本差异的地方单独标注。

## 五块区域

《Java 虚拟机规范》只规定这几块区域**应该存在**，没规定怎么实现。

![JVM 运行时数据区的划分](/imgs/jvm/runtime-areas/image-20250601205726014.png)

HotSpot 的实现是：

| 区域 | 归属 | 里面放什么 | 生命周期 | 是否被 GC 管理 | 耗尽时 |
| --- | --- | --- | --- | --- | --- |
| 程序计数器 | 线程私有 | 当前字节码指令地址 | 随线程 | 否 | 不会耗尽 |
| 虚拟机栈 | 线程私有 | 栈帧（局部变量、操作数栈…） | 随线程 | 否 | `StackOverflowError` 或 `OutOfMemoryError` |
| 本地方法栈 | 线程私有 | native 方法的栈帧 | 随线程 | 否 | 同上 |
| 堆 | 线程共享 | 对象实例、数组、字符串常量池、静态变量 | 随 JVM | 是（主战场） | `OutOfMemoryError: Java heap space` |
| 方法区 | 线程共享 | 类元数据、运行时常量池 | 随 JVM | 部分（类卸载） | `OutOfMemoryError: Metaspace` |

再算上一块规范里没提、但实际问题几乎都出在它身上的：**直接内存**。它不属于运行时数据区，是进程的本地内存，`ByteBuffer.allocateDirect` 和 FFM 的 `MemorySegment` 都从这里拿空间，耗尽时报 `OutOfMemoryError: Direct buffer memory`。

类加载的五个阶段走完，执行引擎才开始使用这几块区域：

![类加载完成后执行引擎使用运行时数据区](/imgs/jvm/runtime-areas/image-20250601205824352.png)

完整的内存布局如下，灰色的为线程私有，红色的为线程共享：

![JVM 内存布局：私有区与共享区](/imgs/jvm/runtime-areas/image-20200217095902627-1615442565652.png)

一个 JVM 实例对应一个 `Runtime` 实例，这个 `Runtime` 对象就是上图中那块“运行时数据区”的入口——每个 JVM 只有一个。

虚拟机启动时会把实际配置打进日志，加 `-Xlog:gc+init=debug`：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.009s][info][gc,init] Version: 17.0.17+8-LTS-360 (release)
[0.009s][info][gc,init] CPUs: 20 total, 20 available
[0.009s][info][gc,init] Memory: 32581M
[0.009s][info][gc,init] Compressed Oops: Enabled (32-bit)
[0.009s][info][gc,init] Heap Region Size: 1M
[0.009s][info][gc,init] Heap Min Capacity: 256M</code></pre>
</div>

`Compressed Oops: Enabled (32-bit)` 决定对象头里类型指针只占 4 字节，是后面理解对象布局和 32GB 上限的起点；`Heap Region Size: 1M` 说明收集器是 G1。

## 堆、栈、方法区怎么配合

单纯记住“谁放什么”不够，要知道一次调用里三者怎么串起来。看这段代码：

```java
public class Memory {
    public static void main(String[] args) {   // line 1
        int i = 1;                             // line 2
        Object obj = new Object();             // line 3
        Memory mem = new Memory();             // line 4
        mem.foo(obj);                          // line 5
    }                                          // line 9

    private void foo(Object param) {           // line 6
        String str = param.toString();         // line 7
        System.out.println(str);
    }                                          // line 8
}
```

内存里的分布：

![Memory 例子中栈、堆、方法区的关系](/imgs/jvm/runtime-areas/image-20250601205929195.png)

- `int i = 1` 和 `obj`、`mem` 两个引用在 `main` 的栈帧局部变量表里，占 3 个 slot。
- `new Object()` 和 `new Memory()` 的实例在堆里。
- 两个对象的对象头里各有一个类型指针，指向方法区里 `Object` 和 `Memory` 的类元数据。
- `foo` 调用时新压一个栈帧，`this`（`mem`）在 slot 0，`param` 在 slot 1，`str` 在 slot 2。
- `param.toString()` 生成的字符串是堆里的新对象，`str` 只是引用它。

所以**栈帧里的引用指向堆，堆里的对象头指向方法区**。这两条链决定三件事：对象能不能被回收（从栈帧、静态变量、JNI 引用能不能走到它）、对象是什么类型（去方法区查）、`instanceof` 和虚方法分派依据什么（方法区里的类型信息）。

## 私有和共享，划的到底是什么

“线程私有”最容易被读成“别的线程看不见”。它真正的意思只有一条：**这块内存的分配和释放由这个线程自己负责，不需要同步**。

栈上的局部变量是私有的，但局部变量里存的引用指向堆上的对象，那个对象全线程可见：

```java
void build(StringBuilder shared) {
    StringBuilder local = new StringBuilder(); // local 在栈上，对象在堆上
    shared.append(local);                      // 对象被别的线程看到
}
```

反过来，堆上的对象是共享的，但一个刚 `new` 出来、还没赋值给任何字段的对象，此刻也只有当前线程拿得到。**私有说的是分配位置，不是可见性**；可见性由 `volatile`、锁、`final` 这些语义管，跟数据区划分无关。

还有一层误解要说清：JDK 8 之后方法区不在堆里，而是本地内存中的元空间。但**字符串常量池和静态变量从 JDK 7 起就搬到了堆上**。所以“类的元数据在本地内存、静态变量在堆”同时成立，两句话不矛盾。

还有一条规范层面的细节：不同线程的栈帧之间不允许互相引用。一个线程的栈帧里不可能出现指向另一个线程栈帧的指针——所以栈帧之间只通过堆上的对象和方法返回值传递信息，这也是栈能随线程独立销毁的前提。

## 每块区域各回答什么问题

**程序计数器**回答“下一条执行哪”。它是唯一被规范明确排除在 OOM 之外的区域——只需要存一个地址，大小编译期就定了，没有“扩容”这回事。执行 native 方法时它的值是未定义的。

**虚拟机栈**回答“这次调用的上下文是什么”。每进一个方法压一个栈帧，出栈即销毁，遵循先进后出。一个时间点上只有栈顶的帧是“当前栈帧”，执行引擎的所有字节码指令都只针对它。它不参与 GC，但会溢出。

**本地方法栈**回答“native 代码的上下文放哪”。HotSpot 把它和虚拟机栈合并成同一块操作系统线程栈，所以 `-Xss` 同时约束两者。

**堆**回答“对象放哪”。所有线程共享，是 GC 唯一的主战场，也是唯一会随对象数量动态增长的区域。JDK 7 起字符串常量池和静态变量也在堆里。

**方法区**回答“类的结构放哪”。字段、方法、常量池、字节码都在这里，按类为单位组织，一个类只在卸载时释放。JDK 8 起它的实现叫元空间，位于本地内存。

## 虚拟线程改了哪一块

JDK 21 起虚拟线程正式可用，它动的是“栈”这一块。

平台线程 1:1 映射到操作系统线程，一个线程一块固定大小的栈（默认约 1MB，可用 `-Xss` 调整）。虚拟线程是 M:N 的：成千上万个虚拟线程跑在少量载体线程上，它们的栈是**堆上的 `StackChunk` 对象**，按需增长、挂起时收缩，不受 `-Xss` 约束。

两个直接后果：

- `-Xss` 对虚拟线程无效，栈深度上限由 chunk 增长策略和堆空间决定。
- 虚拟线程的栈本身占堆。一个挂起的虚拟线程不是零成本，它的栈帧还在堆里等 resume。

JDK 24 的 JEP 491 又拆掉一个老限制：`synchronized` 块里阻塞不再钉住（pin）载体线程。JDK 21 到 23 上，虚拟线程在 `synchronized` 里做阻塞 IO 会占住载体线程，是当时最常见的性能陷阱。

```mermaid
flowchart TB
    subgraph T["每个线程私有"]
        PC["程序计数器<br/>当前指令地址"]
        S["虚拟机栈<br/>栈帧：局部变量 / 操作数栈 / 动态链接 / 返回地址"]
        NS["本地方法栈<br/>native 帧（HotSpot 与虚拟机栈合并）"]
    end

    subgraph SH["全进程共享"]
        H["堆<br/>对象 / 数组 / 字符串常量池 / 静态变量"]
        M["方法区（元空间）<br/>类元数据 / 运行时常量池"]
    end

    D["直接内存<br/>ByteBuffer / MemorySegment"]

    S -->|"引用"| H
    H -->|"类型指针"| M
    D -.->|"native 分配，GC 不管"| H
```

## 一条判断链

遇到内存问题，先确定是哪块区域，再看它的失败形态：

- 报 `StackOverflowError` → 虚拟机栈，找递归或超深调用链，调 `-Xss`。
- 报 `unable to create native thread` → 线程栈申请失败，通常是线程数 × `-Xss` 超出系统或容器限制。
- 报 `Java heap space` → 堆，看对象增长、`-Xmx`、GC 日志。
- 报 `Metaspace` → 方法区，看动态生成类、类加载器泄漏。
- 报 `Direct buffer memory` → 直接内存，看 NIO 缓冲和 `-XX:MaxDirectMemorySize`。
- 什么都不报但 RSS 一直涨 → 直接内存、线程栈、JIT 代码缓存、本地库，这几个都在堆外。

接下来按“栈 → 堆 → 方法区 → 直接内存”的顺序展开：先看调用怎么组织，再看对象放哪，最后看类元数据和堆外。
