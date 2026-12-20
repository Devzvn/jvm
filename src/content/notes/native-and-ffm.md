---
title: 本地方法栈、JNI 与 FFM API
section: 运行时数据区
order: 17
description: native 方法没有字节码，它怎么被调用、从 JDK 24 起为什么要显式声明原生访问权限。
published: false
---

`native` 方法在 class 文件里是没有 `Code` 属性的——只有名字、描述符和 `ACC_NATIVE` 标志。虚拟机能加载它、能解析它的调用，但执行不了它。这一段缺口由本地方法栈和 native 接口补上。

本文基于 **JDK 25 LTS** 的 HotSpot。native 方法的 class 文件结构与 `UnsatisfiedLinkError` 输出取自本机 `javac 17.0.17`；FFM API 自 JDK 22 正式（JEP 454），本机为 17，未实际运行那一段代码。

## 本地方法栈里有什么

本地方法栈服务于 `native` 方法，结构和虚拟机栈类似：每进一个 native 方法压一个本地帧，放参数、局部变量、返回地址。

![本地方法栈：为 native 方法登记和分配栈帧](/imgs/jvm/native-stack/image-20250601224620550.png)

HotSpot 的实现里，**Java 虚拟机栈和本地方法栈是合并的**——都用同一块操作系统线程栈。这带来两个直接后果：

- `-Xss` 同时约束 Java 调用深度和 native 调用深度。一个 native 方法里再递归调 Java，两边共用同一份额度。
- 栈溢出在 native 层表现为段错误（SIGSEGV）而不是 `StackOverflowError`，因为此时已经出了虚拟机能管辖的范围。JVM 会尝试把它翻译成 `StackOverflowError`，但寄存器状态不总是可恢复。

规范允许虚拟机不实现本地方法栈（如果它不支持 native），HotSpot 支持，所以这块存在。

和虚拟机栈对照一下，两者的差别只在“帧里跑的是什么代码”：

| | 虚拟机栈 | 本地方法栈 |
| --- | --- | --- |
| 服务的代码 | Java 方法（字节码） | native 方法（机器码） |
| 帧里有什么 | 局部变量表、操作数栈、动态链接、返回地址 | 参数、局部变量、返回地址（由具体实现决定） |
| 是否受 GC 管理 | 否 | 否 |
| 溢出表现 | `StackOverflowError` | 通常是 SIGSEGV，JVM 尽力翻译成 `StackOverflowError` |
| HotSpot 实现 | 与本地方法栈合并为一块操作系统线程栈 | 同左 |

## native 方法长什么样

![本地方法接口：Java 与非 Java 代码之间的入口](/imgs/jvm/native-interface/image-20230716160808649.png)

一个 native 方法的声明只比抽象方法多一个 `native` 关键字，没有方法体——它的实现在 Java 之外：

```java
public class NativeDemo {
    public static native int getpid();

    static { System.loadLibrary("nonexistent-lib"); }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>public static native int getpid();
  descriptor: ()I
  flags: (0x0109) ACC_PUBLIC, ACC_STATIC, ACC_NATIVE</code></pre>
</div>

对比普通方法，缺了整个 `Code` 属性：没有 `stack`、没有 `locals`、没有指令、没有异常表。虚拟机拿到这样的方法，执行时不去解释器，而是去**当前类加载器关联的 native 方法表**里找函数指针。

找不到指针就报 `UnsatisfiedLinkError`。上面这个类加载一个不存在的库，报错信息会把整条 `java.library.path` 打出来：

<div class="run-result">
<p>运行结果</p>
<pre><code>Exception in thread "main" java.lang.UnsatisfiedLinkError: no nonexistent-lib in java.library.path: ...
	at java.base/java.lang.ClassLoader.loadLibrary(ClassLoader.java:2434)
	at java.base/java.lang.Runtime.loadLibrary0(Runtime.java:818)</code></pre>
</div>

这个报错在工程里出现，九成是三个原因：库没打进产物、架构不对（x86 的 `.so` 放进 arm 镜像）、`java.library.path` 在容器里被覆盖。

## 绑定的时机

`System.loadLibrary` 只是把库映射进进程，并不立即绑定每个 native 方法。绑定发生在**首次调用**该 native 方法时：虚拟机按 `短名` 或 `长名` 去找导出符号。

- 短名：`Java_pkg_Class_method`，要求方法不是重载。
- 长名：`Java_pkg_Class_method__签名`，重载时用，签名里的 `/` 换成 `_`、`_` 换成 `_1`。

所以同一个 native 方法声明两次（重载），必须用长名，否则第二个会绑定失败。这个细节在写 JNI 时最容易漏。

## JNI 的成本

JNI 是 Java 和本地代码之间的标准桥。它的成本不在“跨语言”这件事本身，而在四件事：

**不能内联。** JIT 看不到 native 方法的实现，调用点只能生成一次真正的调用，无法内联、无法做逃逸分析、无法把参数放进寄存器传递。

**引用要手工管。** Java 对象传给 native 后变成局部引用（local reference），默认在当前 native 方法返回时释放。在 native 里循环创建大量引用而不 `DeleteLocalRef`，会撑爆引用表。JNI 的引用分三种，用错哪一种都会出问题：

| 引用类型 | 生命周期 | 跨线程 | 典型误用 |
| --- | --- | --- | --- |
| LocalRef | 当前 native 调用结束即失效 | 不可 | 存进全局结构，返回后变成野指针 |
| GlobalRef | 显式 `DeleteGlobalRef` 才释放 | 可以 | 忘了删，对象永远回收不掉 |
| WeakGlobalRef | 不阻止 GC，用前要判空 | 可以 | 不判空直接用，GC 后崩溃 |

写 native 代码时，“这个引用要不要跨调用保留”是第一个要回答的问题，答错就是要么崩溃、要么泄漏。

**线程要附着。** native 线程想调 Java 方法，必须先 `AttachCurrentThread` 拿到 `JNIEnv`，用完 `DetachCurrentThread`，否则虚拟机不认这个线程，GC 也不会为它暂停。

**出错就是未定义行为。** 越界写数组、篡改 `final` 字段、持有已回收对象的指针，虚拟机拦不住。JNI 规范把这些叫“未定义行为”，实际表现是随机崩溃或数据错乱。

## JDK 24 起，JNI 要显式授权

JEP 472（JDK 24）把 JNI 的入口变成了**受限操作**：`System.load`、`System.loadLibrary`、`Runtime.load`、`Runtime.loadLibrary`，以及首次绑定 `native` 方法，都需要调用方模块具备“原生访问”权限。

默认行为是警告，不是拒绝：

```text
WARNING: A restricted method in java.lang.System has been called
WARNING: System::load has been called by com.foo.Server in module com.foo
WARNING: Use --enable-native-access=com.foo to avoid a warning for callers in this module
WARNING: Restricted methods will be blocked in a future release unless native access is enabled
```

每个模块最多一条警告，绑定 native 方法的警告只在首次绑定时出现。要消掉它：

```bash
java --enable-native-access=ALL-UNNAMED -jar app.jar
# 或者按模块授权
java --enable-native-access=com.foo,com.bar -jar app.jar
```

`--enable-native-access` 也可以通过 `JDK_JAVA_OPTIONS`、`@argfile`、可执行 jar 的 `Enable-Native-Access: ALL-UNNAMED` 清单属性传入。JDK 24 还带了一个静态扫描工具 `jnativescan`，可以在上线前扫出哪些依赖用到了受限方法。

这个变化的背景是 JNI 的安全模型：加载一个 native 库等于在进程里执行任意代码，而此前这件事没有任何门槛。JEP 472 没有废弃 JNI，只是给它加了一道开关，未来版本会把默认值从 `warn` 切成 `deny`。

## FFM API：JDK 22 起的替代路线

Foreign Function & Memory API 在 JDK 22 正式（JEP 454），提供了一条不写 C 代码就能调本地函数的路径。核心是三个类型：

- `Linker`：找到符号、生成下行调用句柄。
- `MemorySegment`：一段有边界检查的本地内存。
- `Arena`：管 `MemorySegment` 的生命周期，可以是确定性的，也可以交给 GC。

```java
import java.lang.foreign.*;
import java.lang.invoke.MethodHandle;

public class FfmDemo {
    public static void main(String[] args) throws Throwable {
        Linker linker = Linker.nativeLinker();
        MethodHandle strlen = linker.downcallHandle(
            linker.defaultLookup().find("strlen").orElseThrow(),
            FunctionDescriptor.of(ValueLayout.JAVA_LONG, ValueLayout.ADDRESS)
        );
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment s = arena.allocateFrom("hello jvm");
            System.out.println(strlen.invokeExact(s));   // 9
        }
    }
}
```

和 JNI 比，这段代码的好处是**没有 C 侧代码**：不需要 `javac -h` 生成头文件、不需要写 `JNIEXPORT` 函数、不需要编译动态库。`try-with-resources` 结束，`arena` 关闭，本地内存立即释放，不依赖 GC 和 `Cleaner`。

它同样受原生访问限制，需要 `--enable-native-access`。JDK 22 到 24 之间，FFM 的受限行为从“直接抛 `IllegalCallerException`”调整成与 JNI 一致的“先警告”——统一规则是为了让库作者能在两者间迁移而不改用户的命令行。

## 两者怎么选

| 场景 | 选择 | 原因 |
| --- | --- | --- |
| 已有成熟的 C/C++ 库，且需要回调 Java | JNI | FFM 的上行调用（native 调 Java）要靠 `upcallStub`，比 JNI 的回调复杂 |
| 只需要调几个 C 函数 | FFM | 不用写 C、不用编译、不用管 `JNIEnv` |
| 需要访问 C 的结构体、联合体 | FFM | `MemoryLayout` 能描述布局，`varHandle` 直接读写字段 |
| 性能临界路径、每次调用几十纳秒 | 视情况 | 两者都要跨边界，FFM 的下行调用开销与 JNI 同量级，不会有数量级差异 |
| 第三方库已经用 JNI 发布 | JNI | 迁移成本大于收益 |

FFM 没有让 JNI 消失，它的定位是“新的 native 互操作应该用它写”。已有 JNI 库会长期存在，JDK 只是给这条路径加了权限开关。

## 与栈的关系

这一篇讲的是本地方法栈，但真正的结论在调用边界上：**native 方法的栈帧不在 Java 栈里单独占一块，而是和 Java 帧共用操作系统线程栈**。所以一个 native 方法里的深递归，耗尽的是 `-Xss` 给的那点空间；它不会抛 `StackOverflowError`，而是把进程带到 SIGSEGV。

排查这类问题时，`jstack` 只能看到 native 帧的方法名，看不到 native 内部的调用栈——那需要 `gdb` 或 `perf` 从进程级别抓。这也是 JNI 问题的排查成本远高于纯 Java 问题的原因之一。
