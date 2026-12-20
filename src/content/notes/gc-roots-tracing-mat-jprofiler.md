---
title: GC Roots 溯源：jmap、MAT 与 JProfiler
section: 垃圾回收
order: 32
description: 从堆快照到引用链，查清"这个对象到底被谁撑着"，以及怎么用一次 OOM 现场定位到具体代码行。
published: false
---

上一篇讲的是"怎么判定对象是垃圾"。线上更常见的问题方向正好相反：**这个对象明明该被回收，为什么还活着？** 答案只能从引用链上找——从对象出发往上追，一直追到某个 GC Root。这个过程叫 GC Roots 溯源。

本文基于 **JDK 25 LTS** 的 HotSpot。dump 生成与文件大小取自本机 `java 17.0.17`（Windows x64，G1）。

## 为什么要溯源

可达性分析的回答是"不可达即垃圾"。但排查内存问题时，我们手上是一个**可达**的对象：它占着几百 MB，业务上早就没用了，GC 每次都绕过它。

这时需要的不是"再跑一次 GC"，而是回答：**从哪个根出发、经过哪条引用链，能到达这个对象？** 只要找到链上的关键一环——一个静态 Map、一个没关闭的连接池、一个还在跑的线程——就能切断它。

这就是 MAT 和 JProfiler 这类工具的用途：不是看"内存里有什么"，而是看"谁在持有它"。

## 先拿到堆快照

溯源的前提是一份 Heap Dump（堆转储文件）。

### 方法一：命令行 jmap

```bash
jmap -dump:format=b,live,file=heap.hprof <pid>
```

`live` 表示只 dump 存活对象（会先触发一次 Full GC），排查泄漏时通常加它，文件更小、噪声更少。

JDK 7 之后更推荐 `jcmd`，功能等价且不断更新：

```bash
jcmd <pid> GC.heap_dump /path/heap.hprof
```

![jmap 生成 dump：先看进程号，再导出](/imgs/jvm/gc-algorithms/v2-a400297751ae1dc5bd84b7f47180838d_720w.jpg)

### 方法二：JVisualVM

JVisualVM 可以在图形界面里捕获 Heap Dump。注意一点：**捕获的 Heap Dump 文件是一个临时文件，关闭 JVisualVM 后会自动删除**，要保留必须另存。

捕获方式：

- 在左侧 Application 子窗口中右击对应应用，选择 Heap Dump。
- 在 Monitor 子标签页点击 Heap Dump 按钮。

本地应用的 Heap Dump 会作为应用标签页的一个子标签打开，同时在左侧 Application 栏对应一个带时间戳的节点。右击该节点选择 Save As 即可保存到本地。

### 方法三：OOM 时自动 dump

生产环境最常用的是让 JVM 在 OOM 时自己存现场：

```bash
-XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/path/dumps
```

下面这段代码就是复现用的样本：

```java
public class HeapOOM {
    byte[] buffer = new byte[1 * 1024 * 1024];

    public static void main(String[] args) {
        ArrayList<HeapOOM> list = new ArrayList<>();
        int count = 0;
        try {
            while (true) {
                list.add(new HeapOOM());
                count++;
            }
        } catch (Throwable e) {
            System.out.println("count:" + count);
            System.out.println("error:" + e);
        }
    }
}
```

`java -Xms8m -Xmx8m -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=. HeapOOM` 的实测输出：

<div class="run-result">
<p>运行结果</p>
<pre><code>java.lang.OutOfMemoryError: Java heap space
Dumping heap to .\java_pid16680.hprof ...
Heap dump file created [6062204 bytes in 0.006 secs]
count:3
error:java.lang.OutOfMemoryError Java heap space</code></pre>
</div>

8MB 的堆只塞进了 3 个 1MB 对象——剩下的空间被 G1 的 region 预留、类元数据和运行开销占了。**"堆 8MB"从来不等于"能用 8MB"**，这一点在估算容量时经常被忽略。

注意 `count:3` 能打印出来，是因为 `catch` 接住的是 `Throwable` 而不是 `Exception`——`OutOfMemoryError` 是 `Error`，不是 `Exception`。这个细节在第 4 组讲栈溢出时出现过一次，是同一类坑。

## MAT 是什么

MAT 是 Memory Analyzer 的简称，一款功能强大的 Java 堆内存分析器，用于查找内存泄漏以及查看内存消耗情况。

MAT 基于 Eclipse 开发，是免费的性能分析工具，可以在 `eclipse.org/mat` 下载使用。

![Memory Analyzer 的欢迎页：几种常用分析入口](/imgs/jvm/gc-algorithms/v2-37a05dac219b7f74bdb5ea06d075087f_720w.jpg)

## 用 MAT 打开 dump

打开 dump 后，就能看到有哪些对象可以作为 GC Roots：

![MAT 的 gc_roots 视图：按根的类型分组统计](/imgs/jvm/gc-algorithms/v2-f1453711099387bf821c713509884663_720w.jpg)

这张图里的分组很能说明问题：

| 根类型 | 数量 | 对应上一篇的哪一类 |
| --- | --- | --- |
| System Class | 1654 | JVM 内部引用（系统类、基本类型 Class） |
| JNI Global | 32 | 本地方法栈 / JNI 引用 |
| Thread | 11 | 虚拟机栈中引用的对象 |
| Busy Monitor | 3 | 被 `synchronized` 持有的对象 |

MAT 把上一节那张理论清单变成了可以数的东西。**1600 多个 System Class 根是常态**，不是异常；真正要关注的是 Thread 和 Busy Monitor 这两类，它们直接对应业务代码。

排查时的典型路径是：从最大的对象出发，右键 → Path to GC Roots → exclude weak/soft references。排除弱引用和软引用很重要，否则追到的往往是一个缓存框架的 `WeakHashMap`，对定位泄漏没有帮助。

MAT 里更常用的两个视图：

- **Histogram**：按类统计实例数和占用，回答"哪类对象最多"。
- **Dominator Tree**：按"谁持有谁、释放谁能释放最多内存"排序，回答"干掉哪个对象能省最多内存"。

## JProfiler 的 GC Roots 溯源

实际开发中一般不会查找全部的 GC Roots，而是查某个对象的整个链路，这时用 JProfiler 更方便：

![JProfiler 的 Heap Walker：从对象出发看引用链](/imgs/jvm/gc-algorithms/v2-f990b0e529fab80fd2c51e0e12710c34_720w.jpg)

![JProfiler 的引用视图：能一路追到具体的类和字段](/imgs/jvm/gc-algorithms/image-20201103201833286.png)

MAT 强在离线分析大 dump，JProfiler 强在**连着活进程看**：可以实时看对象、看线程、看引用链，不需要先落盘。

## 怎么判断 OOM 的原因

OOM 发生时，排查顺序可以固定成三步：

**第一步：看最大的对象是什么。** 用 MAT 打开 dump，点 Biggest Objects，能看到占内存最多的对象。

![Biggest Objects：直接列出占用最大的对象及其大小](/imgs/jvm/gc-algorithms/v2-9e87d7f9410577c6377b497714c9bc65_720w.jpg)

如果最大的对象是一个业务集合（`ArrayList`、`HashMap`），基本可以确定是"数据只增不删"；如果是一堆 `byte[]`，可能是缓冲区或大文件处理；如果是 `char[]`/`byte[]` 且数量巨大，考虑 String 相关。

**第二步：看是哪个线程造的。** 通过线程视图能定位到具体代码位置：

![JProfiler 的线程视图：红色高亮指向 OOM 抛出的调用栈](/imgs/jvm/gc-algorithms/v2-b54ebc06e0bc4dee0e58fd4acda83dc7_720w.jpg)

图中红色那几行是 `OutOfMemoryError.<init>` → `HeapOOM.<init>`（第 48 行）→ `HeapOOM.main`（第 20 行）。**异常对象自己记录了它是在哪创建的**，这条链路直接指到出问题的代码行。

**第三步：判断是泄漏还是不够用。** 把堆按时间切成几段 dump（比如每 10 分钟一次），对比同一类对象的数量：

- 持续上升、GC 后也降不下来 → 泄漏，去追引用链。
- 稳定在一个高位、GC 后能降 → 峰值需求大，调 `-Xmx` 或优化数据结构。
- 锯齿状且频率变高 → 分配速率过高，考虑减少临时对象或换收集器。

这一步是很多人跳过的：**只看一份 dump 无法区分"泄漏"和"就是需要这么多"**，必须看趋势。

## 结论

- 溯源要回答的是"谁在持有这个对象"，方向是从对象往根追，不是从根往下遍历。
- 拿 dump 有三条路：`jmap`/`jcmd`、JVisualVM（临时文件要另存）、OOM 时自动 dump。
- 生产环境应该常开 `-XX:+HeapDumpOnOutOfMemoryError`，否则 OOM 之后没有现场。
- MAT 适合离线分析大 dump，gc_roots 视图能把 GC Roots 的类型和数量直接列出来；JProfiler 适合连着活进程追引用链。
- OOM 排查三步：看最大对象 → 看线程和调用栈 → 隔时间对比几份 dump 判断泄漏还是不够用。
- `OutOfMemoryError` 是 `Error` 不是 `Exception`，`catch (Exception)` 接不住它。
