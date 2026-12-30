use candle_core::{Result, Tensor};
use candle_nn::{Linear, Module};
#[cfg(feature = "q4")]
use candle_core::quantized::{QMatMul};

pub(crate) enum LinearW {
    Dense(Linear),
    #[cfg(feature = "q4")]
    Q4(QMatMul),
}

impl LinearW {
    pub fn new(weight: Tensor, bias: Option<Tensor>) -> Self {
        Self::Dense(Linear::new(weight, bias))
    }

    pub fn forward(&self, x: &Tensor) -> Result<Tensor> {
        match self {
            Self::Dense(linear) => linear.forward(x),
            #[cfg(feature = "q4")]
            Self::Q4(q) => {
                let input = x.contiguous()?.to_dtype(candle_core::DType::F32)?;
                q.forward(&input)?.to_dtype(x.dtype())
            }
        }
    }
}
