package com.anzhiyu.yuyucode.kit.remote

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/** A batch check and its one-time answer are valid only on the connection the user reviewed. */
class BatchAnswerScope : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<BatchAnswerScope>
}
